// The database rules, run on a real Postgres (PGlite) with the parts of Supabase they need.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const SARA = '00000000-0000-4000-8000-00000000000a', ALI = '00000000-0000-4000-8000-00000000000b', EVE = '00000000-0000-4000-8000-00000000000c';
let db, budget;

/** Runs SQL as a signed-in person, the way the app's requests arrive. */
async function as(user, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('test.uid', $1, true)", [user || '']);
    await tx.exec(`set local role ${user ? 'authenticated' : 'anon'}`);
    return (await tx.query(sql, params)).rows;
  });
}
const entries = async (who) => (await as(who, 'select id, owner from public.transactions order by id'));
const addEntry = (who, id, extra = '') => as(who, `insert into public.transactions (budget_id, id, date, amount, category) values ($1, $2, '2026-12-20', 10, 'Grocery') ${extra} returning id`, [budget, id]);
const invite = (email, role = 'editor', who = SARA) => as(who, 'select public.invite_person($1, $2, $3)', [budget, email, role]);
const accept = async (who) => { const [i] = await as(who, 'select * from public.my_invites()'); return as(who, 'select public.answer_invite($1, true) as id', [i.id]); };

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; grant usage on schema auth, public to anon, authenticated;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create publication supabase_realtime;`);
  const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  await db.exec(schema); // the file promises it can be run again
  for (const [id, email, name] of [[SARA, 'sara@example.com', 'Sara'], [ALI, 'Ali@Example.com', 'Ali'], [EVE, 'eve@example.com', 'Eve']]) {
    await db.query('insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ($1, $2, now(), $3)', [id, email, { full_name: name }]);
  }
  [{ id: budget }] = await as(SARA, `insert into public.budgets (owner, categories) values ($1, '[{"name":"Grocery","type":"Expense","expenseType":"Variable"}]') returning id`, [SARA]);
  await addEntry(SARA, 's1');
});

describe('sharing a budget', () => {
  test('nobody else sees a budget that is not shared', async () => {
    for (const who of [ALI, EVE]) assert.deepEqual([await entries(who), await as(who, 'select id from public.budgets')], [[], []]);
    await assert.rejects(addEntry(ALI, 'x'), /row-level security/);
    await assert.rejects(as(null, 'select * from public.budgets'), /permission denied/);
    await assert.rejects(as(null, 'select * from public.my_invites()'), /permission denied/);
  });
  test('the invited person sees the invitation; others do not', async () => {
    await invite(' ali@example.com ');
    const [i] = await as(ALI, 'select * from public.my_invites()');
    assert.deepEqual([i.from_name, i.role], ['Sara', 'editor']);
    assert.deepEqual(await as(EVE, 'select * from public.my_invites()'), []);
    assert.deepEqual(await as(EVE, 'select * from public.budget_invites'), []);
    await assert.rejects(as(EVE, 'select public.answer_invite($1, true)', [i.id]), /no longer available/);
    assert.deepEqual(await entries(ALI), [], 'nothing is visible before accepting');
  });
  test('an address that was not confirmed gets nothing', async () => {
    await db.query('update auth.users set email_confirmed_at = null where id = $1', [ALI]);
    assert.deepEqual(await as(ALI, 'select * from public.my_invites()'), []);
    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [ALI]);
  });
  test('after accepting, both see and change the same entries', async () => {
    assert.equal((await accept(ALI))[0].id, budget);
    await addEntry(ALI, 'a1');
    assert.deepEqual(await entries(SARA), [{ id: 'a1', owner: ALI }, { id: 's1', owner: SARA }]);
    // Ali corrects Sara's entry: it stays Sara's.
    await addEntry(ALI, 's1', 'on conflict (budget_id, id) do update set amount = 25, owner = excluded.owner');
    assert.equal((await entries(SARA))[1].owner, SARA);
    const [b] = await as(ALI, 'select * from public.my_budget_list()');
    assert.deepEqual([b.mine, b.role, b.owner_name, b.people, b.active], [false, 'editor', 'Sara', 2, true]);
  });
  test('a change by one person marks the budget as changed for the other', async () => {
    const at = async () => (await as(SARA, 'select updated_at from public.budgets'))[0].updated_at.getTime();
    const t0 = await at();
    await new Promise((r) => setTimeout(r, 15));
    await addEntry(ALI, 'a2');
    const t1 = await at(); assert.ok(t1 > t0);
    await new Promise((r) => setTimeout(r, 15));
    await as(ALI, "delete from public.transactions where id = 'a2'");
    assert.ok((await at()) > t1);
  });
  test('an editor cannot take over, delete or re-share the budget', async () => {
    await as(ALI, 'update public.budgets set owner = $1', [ALI]);
    assert.equal((await as(SARA, 'select owner from public.budgets'))[0].owner, SARA);
    await as(ALI, 'delete from public.budgets');
    assert.equal((await as(SARA, 'select id from public.budgets')).length, 1);
    await assert.rejects(invite('eve@example.com', 'editor', ALI), /Only the owner/);
    await assert.rejects(as(ALI, "insert into public.budget_members values ($1, $2, 'editor')", [budget, EVE]), /permission denied/);
  });
  test('categories are saved for the shared budget', async () => {
    await as(ALI, 'select public.save_budget($1, $2, $3, $4)', [budget, [{ name: 'Food', type: 'Expense', expenseType: 'Variable' }], [], { Grocery: 'Food' }]);
    assert.deepEqual((await as(SARA, 'select distinct category from public.transactions')), [{ category: 'Food' }]);
  });
  test('a repeating entry someone deleted does not come back', async () => {
    assert.equal((await addEntry(SARA, 'auto-1')).length, 1);
    await as(ALI, "delete from public.transactions where id = 'auto-1'");
    assert.equal((await addEntry(SARA, 'auto-1', 'on conflict do nothing')).length, 0);
  });
  test('a viewer reads but cannot change', async () => {
    const seen = async () => (await as(ALI, 'select updated_at from public.budgets'))[0].updated_at.getTime();
    const t0 = await seen();
    await new Promise((r) => setTimeout(r, 15));
    await invite('ali@example.com', 'viewer'); // changes the access of someone already in
    assert.ok((await seen()) > t0, 'their app hears about it');
    assert.ok((await entries(ALI)).length);
    await assert.rejects(addEntry(ALI, 'v1'), /row-level security/);
    await as(ALI, 'delete from public.transactions');
    assert.equal((await entries(SARA)).length, 2);
    await assert.rejects(as(ALI, "select public.save_budget($1, '[]', '[]')", [budget]), /view this budget/);
  });
  test('someone who deletes their account leaves their entries', async () => {
    await invite('ali@example.com', 'editor');
    await as(ALI, 'select public.delete_my_account()');
    assert.deepEqual(await entries(SARA), [{ id: 'a1', owner: null }, { id: 's1', owner: SARA }]);
  });
  test('removing someone ends their access at once', async () => {
    await invite('eve@example.com'); await accept(EVE);
    assert.equal((await entries(EVE)).length, 2);
    assert.equal((await as(SARA, 'select * from public.budget_people($1)', [budget])).length, 2);
    await as(SARA, 'select public.remove_person($1, $2)', [budget, EVE]);
    assert.deepEqual(await entries(EVE), []);
    assert.deepEqual(await as(EVE, 'select * from public.budget_people($1)', [budget]), []);
  });
  test('deleting the owner deletes the budget for everyone', async () => {
    await invite('eve@example.com'); await accept(EVE);
    await as(SARA, 'select public.delete_my_account()');
    assert.equal((await db.query('select 1 from public.transactions')).rows.length, 0);
    assert.deepEqual(await as(EVE, 'select * from public.my_budget_list()'), []);
  });
});
