-- Hesab accounts: run once in Supabase → SQL Editor → New query → Run.
-- Safe to run again: every statement replaces or skips what already exists.

-- ───────────── profiles: one row per account, created automatically at sign-up

create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) between 1 and 60),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Each person can read and change only their own profile. Rows are created by the trigger below and
-- removed with the account, so there is no insert or delete policy.
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- Access is granted here on purpose, so it works whether or not the project gives new tables API
-- access automatically. Signed-out visitors get nothing; signed-in people can read (their own row,
-- through the policy above) and change only the name.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- New account → new profile, named from the sign-up form or the Google account.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    nullif(left(trim(coalesce(
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name',
      split_part(new.email, '@', 1)
    )), 60), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ───────────── deleting an account (required by the App Store and good practice everywhere)

-- Deletes the signed-in user. Everything that references auth.users with "on delete cascade"
-- (the profile, and later the budget) is deleted with it.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- ───────────── budgets: the budget kept in the account (one per account for now)

create table if not exists public.budgets (
  id              uuid primary key default gen_random_uuid(),
  owner           uuid not null unique default auth.uid() references auth.users (id) on delete cascade,
  weeks_per_block int  not null default 4 check (weeks_per_block between 1 and 8),
  categories      jsonb not null default '[]' check (jsonb_typeof(categories) = 'array'),
  plans           jsonb not null default '[]' check (jsonb_typeof(plans) = 'array'),
  lists           jsonb not null default '[]' check (jsonb_typeof(lists) = 'array'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

alter table public.budgets enable row level security;

drop policy if exists "budgets: own" on public.budgets;
create policy "budgets: own" on public.budgets
  for all to authenticated
  using ((select auth.uid()) = owner) with check ((select auth.uid()) = owner);

revoke all on public.budgets from anon, authenticated;
grant select, insert, update, delete on public.budgets to authenticated;

drop trigger if exists budgets_touch on public.budgets;
create trigger budgets_touch before update on public.budgets
  for each row execute function public.touch_updated_at();

-- ───────────── transactions: one row per entry

create table if not exists public.transactions (
  budget_id    uuid not null references public.budgets (id) on delete cascade,
  id           text not null check (char_length(id) between 1 and 64),
  owner        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date         date not null,
  amount       numeric(14, 2) not null check (amount >= 0 and amount < 1e12),
  category     text not null default '' check (char_length(category) <= 80),
  type         text not null default '' check (char_length(type) <= 20),
  expense_type text not null default '' check (char_length(expense_type) <= 20),
  note         text not null default '' check (char_length(note) <= 500),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (budget_id, id)
);

create index if not exists transactions_owner_idx on public.transactions (owner);
create index if not exists transactions_budget_date_idx on public.transactions (budget_id, date);

alter table public.transactions enable row level security;

-- Rows belong to their owner, and can only be written into a budget the same person owns.
drop policy if exists "transactions: own" on public.transactions;
create policy "transactions: own" on public.transactions
  for all to authenticated
  using ((select auth.uid()) = owner)
  with check (
    (select auth.uid()) = owner
    and exists (select 1 from public.budgets b where b.id = budget_id and b.owner = (select auth.uid()))
  );

revoke all on public.transactions from anon, authenticated;
grant select, insert, update, delete on public.transactions to authenticated;

drop trigger if exists transactions_touch on public.transactions;
create trigger transactions_touch before update on public.transactions
  for each row execute function public.touch_updated_at();

-- Saves categories and budgets in one step: renames entries of renamed (or merged) categories and
-- copies each category's type onto its entries. Runs as the caller, so the policies above apply.
create or replace function public.save_categories(p_categories jsonb, p_plans jsonb, p_renames jsonb default '{}'::jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  bid uuid;
begin
  update public.budgets set categories = p_categories, plans = p_plans
    where owner = (select auth.uid()) returning id into bid;
  if bid is null then
    raise exception 'No budget in this account' using errcode = 'P0002';
  end if;
  if p_renames is not null and p_renames <> '{}'::jsonb then
    update public.transactions t set category = p_renames ->> t.category
      where t.budget_id = bid and p_renames ? t.category;
  end if;
  update public.transactions t
    set type = coalesce(c ->> 'type', ''), expense_type = coalesce(c ->> 'expenseType', '')
    from jsonb_array_elements(p_categories) c
    where t.budget_id = bid and t.category = c ->> 'name'
      and (t.type is distinct from coalesce(c ->> 'type', '') or t.expense_type is distinct from coalesce(c ->> 'expenseType', ''));
end;
$$;

revoke all on function public.save_categories(jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_categories(jsonb, jsonb, jsonb) to authenticated;

-- ───────────── sharing: other people with a Hesab account can use a budget
--
-- The owner invites an email address. Whoever signs in to Hesab with that (confirmed) address sees the
-- invitation in the app and accepts it there; no link or email is involved. Editors change the budget,
-- viewers only read it.

create table if not exists public.budget_members (
  budget_id  uuid not null references public.budgets (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  role       text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (budget_id, user_id)
);
create index if not exists budget_members_user_idx on public.budget_members (user_id);

create table if not exists public.budget_invites (
  id         uuid primary key default gen_random_uuid(),
  budget_id  uuid not null references public.budgets (id) on delete cascade,
  email      text not null check (email = lower(email) and char_length(email) <= 254),
  role       text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  unique (budget_id, email)
);
create index if not exists budget_invites_email_idx on public.budget_invites (email);

-- Repeating entries that someone deleted, so another person's phone doesn't record them again.
create table if not exists public.removed_repeats (
  budget_id uuid not null references public.budgets (id) on delete cascade,
  id        text not null,
  primary key (budget_id, id)
);

-- The budget a person last opened, so a new phone opens the same one.
alter table public.profiles add column if not exists active_budget uuid references public.budgets (id) on delete set null;
grant update (active_budget) on public.profiles to authenticated;

-- Who may do what. These run with the owner's rights so the policies below don't call each other in a circle.
create or replace function public.my_budgets()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select id from public.budgets where owner = auth.uid()
  union select budget_id from public.budget_members where user_id = auth.uid();
$$;
create or replace function public.my_editable_budgets()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select id from public.budgets where owner = auth.uid()
  union select budget_id from public.budget_members where user_id = auth.uid() and role = 'editor';
$$;
-- The signed-in person's address, only once they have proved it is theirs.
create or replace function public.my_email()
returns text language sql stable security definer set search_path = '' as $$
  select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null;
$$;

alter table public.budget_members enable row level security;
alter table public.budget_invites enable row level security;
alter table public.removed_repeats enable row level security;
revoke all on public.budget_members, public.budget_invites, public.removed_repeats from anon, authenticated;
-- Changes go through the functions below. Reading invitations is allowed so they can appear live.
grant select on public.budget_members, public.budget_invites to authenticated;

drop policy if exists "members: read own budgets" on public.budget_members;
create policy "members: read own budgets" on public.budget_members
  for select to authenticated using (budget_id in (select public.my_budgets()));

drop policy if exists "invites: read mine" on public.budget_invites;
create policy "invites: read mine" on public.budget_invites
  for select to authenticated using (email = (select public.my_email()));

drop policy if exists "budgets: own" on public.budgets;
drop policy if exists "budgets: read" on public.budgets;
create policy "budgets: read" on public.budgets
  for select to authenticated using ((select auth.uid()) = owner or id in (select public.my_budgets()));
drop policy if exists "budgets: create own" on public.budgets;
create policy "budgets: create own" on public.budgets
  for insert to authenticated with check ((select auth.uid()) = owner);
drop policy if exists "budgets: edit" on public.budgets;
create policy "budgets: edit" on public.budgets
  for update to authenticated
  using ((select auth.uid()) = owner or id in (select public.my_editable_budgets()))
  with check ((select auth.uid()) = owner or id in (select public.my_editable_budgets()));
drop policy if exists "budgets: delete own" on public.budgets;
create policy "budgets: delete own" on public.budgets
  for delete to authenticated using ((select auth.uid()) = owner);

drop policy if exists "transactions: own" on public.transactions;
drop policy if exists "transactions: read" on public.transactions;
create policy "transactions: read" on public.transactions
  for select to authenticated using (budget_id in (select public.my_budgets()));
drop policy if exists "transactions: add" on public.transactions;
create policy "transactions: add" on public.transactions
  for insert to authenticated with check (budget_id in (select public.my_editable_budgets()));
drop policy if exists "transactions: change" on public.transactions;
create policy "transactions: change" on public.transactions
  for update to authenticated
  using (budget_id in (select public.my_editable_budgets()))
  with check (budget_id in (select public.my_editable_budgets()));
drop policy if exists "transactions: remove" on public.transactions;
create policy "transactions: remove" on public.transactions
  for delete to authenticated using (budget_id in (select public.my_editable_budgets()));

-- A budget never changes hands, whatever a client sends.
create or replace function public.keep_budget_owner()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.id := old.id;
  new.owner := old.owner;
  return new;
end;
$$;
drop trigger if exists budgets_keep_owner on public.budgets;
create trigger budgets_keep_owner before update on public.budgets
  for each row execute function public.keep_budget_owner();

-- transactions.owner is who added the entry. When that person deletes their account, the entry stays in
-- the shared budget without a name. (Entries of the budget's own owner go with the budget.)
alter table public.transactions alter column owner drop not null;
alter table public.transactions drop constraint if exists transactions_owner_fkey;
alter table public.transactions add constraint transactions_owner_fkey
  foreign key (owner) references auth.users (id) on delete set null;

create or replace function public.entry_written()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.id like 'auto-%' and exists (
      select 1 from public.removed_repeats r where r.budget_id = new.budget_id and r.id = new.id
    ) then
      return null; -- someone deleted this repeating entry; don't bring it back
    end if;
    new.owner := coalesce(auth.uid(), new.owner);
  elsif new.owner is not null then
    new.owner := old.owner;
  end if;
  return new;
end;
$$;
drop trigger if exists transactions_written on public.transactions;
create trigger transactions_written before insert or update on public.transactions
  for each row execute function public.entry_written();

create or replace function public.entry_removed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.id like 'auto-%' and exists (select 1 from public.budgets b where b.id = old.budget_id) then
    insert into public.removed_repeats (budget_id, id) values (old.budget_id, old.id) on conflict do nothing;
  end if;
  return old;
end;
$$;
drop trigger if exists transactions_removed on public.transactions;
create trigger transactions_removed after delete on public.transactions
  for each row execute function public.entry_removed();

-- Any change to a budget's entries also marks the budget as changed. The other people's apps listen to
-- that one row and reload.
create or replace function public.entries_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.budgets set updated_at = now() where id in (select distinct budget_id from changed);
  return null;
end;
$$;
drop trigger if exists transactions_changed_ins on public.transactions;
create trigger transactions_changed_ins after insert on public.transactions
  referencing new table as changed for each statement execute function public.entries_changed();
drop trigger if exists transactions_changed_upd on public.transactions;
create trigger transactions_changed_upd after update on public.transactions
  referencing new table as changed for each statement execute function public.entries_changed();
drop trigger if exists transactions_changed_del on public.transactions;
create trigger transactions_changed_del after delete on public.transactions
  referencing old table as changed for each statement execute function public.entries_changed();

-- Like save_categories above, for a chosen budget (that one stays for older versions of the app).
create or replace function public.save_budget(p_budget uuid, p_categories jsonb, p_plans jsonb, p_renames jsonb default '{}'::jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update public.budgets set categories = p_categories, plans = p_plans where id = p_budget;
  if not found then
    raise exception 'You can view this budget but not change it.' using errcode = '42501';
  end if;
  if p_renames is not null and p_renames <> '{}'::jsonb then
    update public.transactions t set category = p_renames ->> t.category
      where t.budget_id = p_budget and p_renames ? t.category;
  end if;
  update public.transactions t
    set type = coalesce(c ->> 'type', ''), expense_type = coalesce(c ->> 'expenseType', '')
    from jsonb_array_elements(p_categories) c
    where t.budget_id = p_budget and t.category = c ->> 'name'
      and (t.type is distinct from coalesce(c ->> 'type', '') or t.expense_type is distinct from coalesce(c ->> 'expenseType', ''));
end;
$$;

-- The budgets the signed-in person can open.
create or replace function public.my_budget_list()
returns table (id uuid, mine boolean, role text, owner_name text, people int, active boolean)
language sql stable security definer set search_path = '' as $$
  select b.id, b.owner = auth.uid(),
    case when b.owner = auth.uid() then 'owner' else m.role end,
    coalesce(p.display_name, 'Someone'),
    1 + (select count(*)::int from public.budget_members x where x.budget_id = b.id),
    b.id is not distinct from (select active_budget from public.profiles where profiles.id = auth.uid())
  from public.budgets b
  left join public.budget_members m on m.budget_id = b.id and m.user_id = auth.uid()
  left join public.profiles p on p.id = b.owner
  where b.owner = auth.uid() or m.user_id is not null
  order by 2 desc, b.created_at;
$$;

-- Everyone in a budget; the owner also sees invitations that are still waiting.
create or replace function public.budget_people(p_budget uuid)
returns table (user_id uuid, invite_id uuid, name text, email text, role text)
language sql stable security definer set search_path = '' as $$
  select * from (
    select b.owner, null::uuid, coalesce(p.display_name, ''), u.email::text, 'owner'
      from public.budgets b join auth.users u on u.id = b.owner left join public.profiles p on p.id = b.owner
      where b.id = p_budget
    union all
    select m.user_id, null::uuid, coalesce(p.display_name, ''), u.email::text, m.role
      from public.budget_members m join auth.users u on u.id = m.user_id left join public.profiles p on p.id = m.user_id
      where m.budget_id = p_budget
    union all
    select null::uuid, i.id, '', i.email, i.role from public.budget_invites i
      join public.budgets b on b.id = i.budget_id
      where i.budget_id = p_budget and b.owner = auth.uid() and i.created_at > now() - interval '30 days'
  ) everyone
  where p_budget in (select public.my_budgets());
$$;

-- Owner: invite an address, or change the access of someone already invited or already in.
-- It never tells whether that address has an account.
create or replace function public.invite_person(p_budget uuid, p_email text, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  addr text := lower(trim(p_email));
  other uuid;
begin
  if not exists (select 1 from public.budgets where id = p_budget and owner = auth.uid()) then
    raise exception 'Only the owner can invite people.' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('editor', 'viewer') then
    raise exception 'Unknown access.' using errcode = '22023';
  end if;
  if addr is null or addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if addr = (select lower(email) from auth.users where id = auth.uid()) then
    raise exception 'That is your own email address.' using errcode = '22023';
  end if;
  select m.user_id into other from public.budget_members m join auth.users u on u.id = m.user_id
    where m.budget_id = p_budget and lower(u.email) = addr;
  if other is not null then
    update public.budget_members set role = p_role where budget_id = p_budget and user_id = other;
    update public.budgets set updated_at = now() where id = p_budget; -- their app learns it at once
    return;
  end if;
  delete from public.budget_invites where budget_id = p_budget and created_at <= now() - interval '30 days';
  if (select count(*) from public.budget_members where budget_id = p_budget)
     + (select count(*) from public.budget_invites where budget_id = p_budget and email <> addr) >= 9 then
    raise exception 'A budget can have up to 10 people.' using errcode = '22023';
  end if;
  insert into public.budget_invites (budget_id, email, role) values (p_budget, addr, p_role)
    on conflict (budget_id, email) do update set role = excluded.role, created_at = now();
end;
$$;

create or replace function public.cancel_invite(p_invite uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.budget_invites i using public.budgets b
    where i.id = p_invite and b.id = i.budget_id and b.owner = auth.uid();
$$;

-- The owner removes someone, or a person leaves.
create or replace function public.remove_person(p_budget uuid, p_user uuid)
returns void language sql security definer set search_path = '' as $$
  with gone as (delete from public.budget_members m
    where m.budget_id = p_budget and m.user_id = p_user
      and (p_user = auth.uid() or exists (select 1 from public.budgets b where b.id = p_budget and b.owner = auth.uid()))
    returning m.budget_id)
  update public.budgets set updated_at = now() where id in (select budget_id from gone); -- the others' apps show it
$$;

-- Invitations waiting for the signed-in person.
create or replace function public.my_invites()
returns table (id uuid, budget_id uuid, from_name text, from_email text, role text)
language sql stable security definer set search_path = '' as $$
  select i.id, i.budget_id, coalesce(p.display_name, ''), u.email::text, i.role
  from public.budget_invites i
  join public.budgets b on b.id = i.budget_id
  join auth.users u on u.id = b.owner
  left join public.profiles p on p.id = b.owner
  where i.email = public.my_email() and i.created_at > now() - interval '30 days'
  order by i.created_at desc;
$$;

create or replace function public.answer_invite(p_invite uuid, p_accept boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  inv public.budget_invites;
begin
  delete from public.budget_invites i
    where i.id = p_invite and i.email = public.my_email() and i.created_at > now() - interval '30 days'
    returning * into inv;
  if inv.id is null then
    raise exception 'This invitation is no longer available. Ask for a new one.' using errcode = '22023';
  end if;
  if not p_accept then return null; end if;
  insert into public.budget_members (budget_id, user_id, role) values (inv.budget_id, auth.uid(), inv.role)
    on conflict (budget_id, user_id) do update set role = excluded.role;
  update public.profiles set active_budget = inv.budget_id where id = auth.uid();
  update public.budgets set updated_at = now() where id = inv.budget_id; -- the owner's app shows the new person
  return inv.budget_id;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'my_budgets()', 'my_editable_budgets()', 'my_email()', 'my_budget_list()', 'budget_people(uuid)',
    'invite_person(uuid, text, text)', 'cancel_invite(uuid)', 'remove_person(uuid, uuid)', 'my_invites()',
    'answer_invite(uuid, boolean)', 'save_budget(uuid, jsonb, jsonb, jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['entry_written()', 'entry_removed()', 'entries_changed()', 'keep_budget_owner()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  -- Live updates (Supabase Realtime); each person only receives rows the policies above let them read.
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach f in array array['budgets', 'budget_invites'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = f) then
        execute format('alter publication supabase_realtime add table public.%I', f);
      end if;
    end loop;
  end if;
end;
$$;
