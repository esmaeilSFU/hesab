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
