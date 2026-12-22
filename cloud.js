// Budget kept in the Hesab account (Supabase): the same calls as the Google Sheets client, so the app's
// offline queue, optimistic saving and refresh work unchanged. Tables and rules: supabase/schema.sql.
import * as account from './account.js';
import { ApiError } from './api.js';

const PAGE = 1000;   // rows per read (the server's limit)
const CHUNK = 500;   // rows per write when uploading a whole budget

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

/** Supabase errors as ApiError: 'auth' and 'network' make the app keep the change and retry later. */
function fail(error) {
  const msg = String(error?.message || error || '');
  if (error?.name === 'TypeError' || /fetch|network|load failed/i.test(msg)) {
    return new ApiError('network', navigator.onLine ? 'Could not reach your Hesab account.' : 'You are offline.');
  }
  if (error?.code === 'PGRST301' || /jwt|not authenticated|invalid claim/i.test(msg) || error?.status === 401) {
    return new ApiError('auth', 'Sign in again to sync your budget.');
  }
  if (error?.code === '42501' && /row-level security/i.test(msg)) return new ApiError('access', 'You can view this budget but not change it.');
  if (error?.code === 'P0002') return new ApiError('nobudget', 'There is no budget in this account yet.');
  return new ApiError('server', msg || 'Your Hesab account could not save this change.');
}

async function run(promise) {
  let res;
  try { res = await promise; } catch (err) { throw fail(err); }
  if (res.error) throw fail(res.error);
  return res;
}

const fromRow = (r) => ({
  row: 0, id: r.id, timestamp: r.created_at || null, date: r.date, amount: Number(r.amount),
  type: r.type || '', expenseType: r.expense_type || '', category: r.category || '', note: r.note || '', by: r.owner || '',
});

const cleanCategories = (cats) => (cats || []).map((c, i) => ({
  name: String(c.name), type: String(c.type || 'Expense'), expenseType: String(c.expenseType || ''), order: Number(c.order) || i + 1,
}));
const cleanPlans = (plans) => (plans || []).map((b) => ({
  category: String(b.category), weeklyTarget: round2(b.weeklyTarget), monthlyPlan: round2(b.monthlyPlan), repeat: b.repeat ?? '',
}));

export class CloudClient {
  /** getSnapshot: the app's current budget, used for category types when saving entries and settings. */
  constructor(getSnapshot, budgetId = null) {
    this.getSnapshot = getSnapshot;
    this.user = account.userId();
    this.budgetId = budgetId; // null: the one last opened, or the person's own
    this.stampSeen = null;
  }

  #db() {
    const db = account.db();
    if (!db || !account.signedIn()) throw new ApiError('auth', 'Sign in to sync your budget.');
    if (account.userId() !== this.user) throw new ApiError('auth', 'A different account is signed in.');
    return db;
  }

  async #rpc(name, args) { return (await run(this.#db().rpc(name, args))).data; }

  /** The budgets this person can open: their own and the ones shared with them. */
  list() { return this.#rpc('my_budget_list'); }

  /** The budget's row, or null when there is none (or this person was removed from it). */
  async fetchBudget() {
    if (!this.budgetId) {
      const all = await this.list();
      const b = all.find((x) => x.active) || all.find((x) => x.mine) || all[0];
      if (!b) return null;
      this.budgetId = b.id;
    }
    const { data } = await run(this.#db().from('budgets').select('id, owner, weeks_per_block, categories, plans, lists, updated_at').eq('id', this.budgetId).maybeSingle());
    return data;
  }

  // ───────────── sharing

  people(budgetId) { return this.#rpc('budget_people', { p_budget: budgetId }); }
  invite(budgetId, email, role) { return this.#rpc('invite_person', { p_budget: budgetId, p_email: email, p_role: role }); }
  cancelInvite(id) { return this.#rpc('cancel_invite', { p_invite: id }); }
  removePerson(budgetId, user) { return this.#rpc('remove_person', { p_budget: budgetId, p_user: user }); }
  /** Invitations waiting for the signed-in person. */
  invites() { return this.#rpc('my_invites'); }
  answer(id, accept) { return this.#rpc('answer_invite', { p_invite: id, p_accept: accept }); }

  /** Other phones and computers of this person open this budget from now on. */
  async remember() {
    await run(this.#db().from('profiles').update({ active_budget: this.budgetId }).eq('id', this.user));
  }

  /** Whether someone (or another device) changed the budget since it was last read. */
  async changed() {
    const { data } = await run(this.#db().from('budgets').select('updated_at').eq('id', await this.#bid()).maybeSingle());
    return data?.updated_at !== this.stampSeen;
  }

  /** Calls back as soon as the budget changes or an invitation arrives. Returns { live(), stop() }. */
  watch({ onChange, onInvite }) {
    const db = this.#db();
    let live = false;
    const channel = db.channel(`hesab-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'budget_invites' }, (e) => { if (e.eventType !== 'DELETE') onInvite(); });
    if (this.budgetId) channel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'budgets', filter: `id=eq.${this.budgetId}` }, () => onChange());
    channel.subscribe((status) => { live = status === 'SUBSCRIBED'; });
    return { live: () => live, stop: () => { live = false; db.removeChannel(channel).catch(() => {}); } };
  }

  async #bid() {
    if (this.budgetId) return this.budgetId;
    const b = await this.fetchBudget();
    if (!b) throw new ApiError('nobudget', 'There is no budget in this account yet.');
    return b.id;
  }

  /** How many entries the account's budget has. */
  async count() {
    const bid = await this.#bid();
    const { count } = await run(this.#db().from('transactions').select('id', { count: 'exact', head: true }).eq('budget_id', bid));
    return count || 0;
  }

  /** The whole budget, in the same shape as the other data sources. */
  async bootstrap() {
    const b = await this.fetchBudget();
    if (!b) throw new ApiError('nobudget', 'There is no budget in this account yet.');
    const transactions = [];
    for (let from = 0; ; from += PAGE) {
      const { data } = await run(this.#db().from('transactions')
        .select('id, date, amount, category, type, expense_type, note, created_at, owner')
        .eq('budget_id', b.id).order('date').order('id').range(from, from + PAGE - 1));
      transactions.push(...data.map(fromRow));
      if (data.length < PAGE) break;
    }
    const people = await this.people(b.id);
    this.stampSeen = b.updated_at;
    return {
      year: new Date().getFullYear(),
      weeksPerBlock: b.weeks_per_block || 4,
      categories: cleanCategories(b.categories),
      budget: cleanPlans(b.plans),
      transactions,
      share: {
        id: b.id, mine: b.owner === this.user,
        role: people.find((p) => p.user_id === this.user)?.role || 'viewer',
        owner: people.find((p) => p.role === 'owner')?.name || '',
        people: people.filter((p) => p.user_id).map((p) => ({ id: p.user_id, name: p.name || p.email })),
      },
    };
  }

  /** Puts a whole budget in the account, as the person's own. replace: first removes the entries already there. */
  async upload(snap, { lists = [], replace = false } = {}) {
    const db = this.#db();
    const { data: b } = await run(db.from('budgets').upsert({
      owner: this.user, weeks_per_block: Number(snap.weeksPerBlock) || 4,
      categories: cleanCategories(snap.categories), plans: cleanPlans(snap.budget), lists,
    }, { onConflict: 'owner' }).select('id').single());
    this.budgetId = b.id;
    if (replace) await run(db.from('transactions').delete().eq('budget_id', b.id));

    const seen = new Set();
    const rows = [];
    let skipped = 0;
    for (const t of snap.transactions || []) {
      const amount = round2(t.amount);
      if (!isDate(t.date) || !(amount >= 0)) { skipped++; continue; }
      let id = String(t.id || '');
      // auto-: the database would refuse a repeating entry whose id was deleted before (see removed_repeats).
      if (!id || id.length > 64 || /^(pending|auto)-/.test(id) || seen.has(id)) id = crypto.randomUUID();
      seen.add(id);
      rows.push(this.#row(b.id, id, t));
    }
    for (let i = 0; i < rows.length; i += CHUNK) {
      await run(db.from('transactions').upsert(rows.slice(i, i + CHUNK), { onConflict: 'budget_id,id' }));
    }
    return { uploaded: rows.length, skipped };
  }

  #row(budgetId, id, t) {
    const cat = (this.getSnapshot()?.categories || []).find((c) => c.name === t.category);
    return {
      budget_id: budgetId, id, owner: this.user, date: t.date, amount: round2(t.amount),
      category: String(t.category || '').slice(0, 80),
      type: String(t.type || cat?.type || 'Expense').slice(0, 20),
      expense_type: String((t.type ? t.expenseType : cat?.expenseType) ?? '').slice(0, 20),
      note: String(t.note || '').slice(0, 500),
    };
  }

  // ───────────── the calls the app's sync queue makes

  /** id: the entry's id, chosen on the phone, so sending the same entry twice saves it once. */
  async add(entry, id = crypto.randomUUID()) {
    const bid = await this.#bid();
    const cat = (this.getSnapshot()?.categories || []).find((c) => c.name === entry.category);
    const row = this.#row(bid, id, { ...entry, type: cat?.type || 'Expense', expenseType: cat?.expenseType || '' });
    // Repeating entries have the same id on every phone: the first one stays, and one that somebody
    // deleted is not recorded again (then nothing comes back).
    const auto = id.startsWith('auto-');
    const { data } = await run(this.#db().from('transactions').upsert(row, { onConflict: 'budget_id,id', ignoreDuplicates: auto })
      .select('id, date, amount, category, type, expense_type, note, created_at, owner').maybeSingle());
    if (data || !auto) return data ? fromRow(data) : null;
    const { data: there } = await run(this.#db().from('transactions')
      .select('id, date, amount, category, type, expense_type, note, created_at, owner').eq('budget_id', bid).eq('id', id).maybeSingle());
    return there ? fromRow(there) : null;
  }

  async update(tx, entry) {
    const bid = await this.#bid();
    const cat = (this.getSnapshot()?.categories || []).find((c) => c.name === entry.category);
    const row = this.#row(bid, tx.id, { ...tx, ...entry, type: cat?.type || tx.type, expenseType: cat?.expenseType ?? tx.expenseType });
    const { data } = await run(this.#db().from('transactions').upsert(row, { onConflict: 'budget_id,id' })
      .select('id, date, amount, category, type, expense_type, note, created_at, owner').single());
    return fromRow(data);
  }

  async remove(tx) {
    const bid = await this.#bid();
    await run(this.#db().from('transactions').delete().eq('budget_id', bid).eq('id', tx.id));
  }

  /** Categories, budgets and renames, all from the app's current budget. */
  async saveCategories(snapshot = this.getSnapshot(), renames = {}) {
    await run(this.#db().rpc('save_budget', {
      p_budget: await this.#bid(), p_categories: cleanCategories(snapshot.categories), p_plans: cleanPlans(snapshot.budget), p_renames: renames || {},
    }));
  }
  setBudget() { return this.saveCategories(); }
  setPlan() { return this.saveCategories(); }
  setRepeat() { return this.saveCategories(); }

  // Shopping lists are kept with the budget.
  async readLists() {
    const b = await this.fetchBudget();
    return Array.isArray(b?.lists) ? b.lists : [];
  }
  async writeLists(rows) {
    const bid = await this.#bid();
    await run(this.#db().from('budgets').update({ lists: rows }).eq('id', bid));
  }
}
