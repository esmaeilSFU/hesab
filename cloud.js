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
  type: r.type || '', expenseType: r.expense_type || '', category: r.category || '', note: r.note || '',
});

const cleanCategories = (cats) => (cats || []).map((c, i) => ({
  name: String(c.name), type: String(c.type || 'Expense'), expenseType: String(c.expenseType || ''), order: Number(c.order) || i + 1,
}));
const cleanPlans = (plans) => (plans || []).map((b) => ({
  category: String(b.category), weeklyTarget: round2(b.weeklyTarget), monthlyPlan: round2(b.monthlyPlan), repeat: b.repeat ?? '',
}));

export class CloudClient {
  /** getSnapshot: the app's current budget, used for category types when saving entries and settings. */
  constructor(getSnapshot) {
    this.getSnapshot = getSnapshot;
    this.user = account.userId();
    this.budgetId = null;
  }

  #db() {
    const db = account.db();
    if (!db || !account.signedIn()) throw new ApiError('auth', 'Sign in to sync your budget.');
    if (account.userId() !== this.user) throw new ApiError('auth', 'A different account is signed in.');
    return db;
  }

  /** The account's budget row, or null when it has none yet. */
  async fetchBudget() {
    const { data } = await run(this.#db().from('budgets').select('id, weeks_per_block, categories, plans, lists, updated_at').eq('owner', this.user).maybeSingle());
    if (data) this.budgetId = data.id;
    return data;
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
        .select('id, date, amount, category, type, expense_type, note, created_at')
        .eq('budget_id', b.id).order('date').order('id').range(from, from + PAGE - 1));
      transactions.push(...data.map(fromRow));
      if (data.length < PAGE) break;
    }
    return {
      year: new Date().getFullYear(),
      weeksPerBlock: b.weeks_per_block || 4,
      categories: cleanCategories(b.categories),
      budget: cleanPlans(b.plans),
      transactions,
    };
  }

  /** Puts a whole budget in the account. replace: first removes the entries already there. */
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
      if (!id || id.length > 64 || id.startsWith('pending-') || seen.has(id)) id = crypto.randomUUID();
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
    const { data } = await run(this.#db().from('transactions').upsert(row, { onConflict: 'budget_id,id' })
      .select('id, date, amount, category, type, expense_type, note, created_at').single());
    return fromRow(data);
  }

  async update(tx, entry) {
    const bid = await this.#bid();
    const cat = (this.getSnapshot()?.categories || []).find((c) => c.name === entry.category);
    const row = this.#row(bid, tx.id, { ...tx, ...entry, type: cat?.type || tx.type, expenseType: cat?.expenseType ?? tx.expenseType });
    const { data } = await run(this.#db().from('transactions').upsert(row, { onConflict: 'budget_id,id' })
      .select('id, date, amount, category, type, expense_type, note, created_at').single());
    return fromRow(data);
  }

  async remove(tx) {
    const bid = await this.#bid();
    await run(this.#db().from('transactions').delete().eq('budget_id', bid).eq('id', tx.id));
  }

  /** Categories, budgets and renames, all from the app's current budget. */
  async saveCategories(snapshot = this.getSnapshot(), renames = {}) {
    await this.#bid();
    await run(this.#db().rpc('save_categories', {
      p_categories: cleanCategories(snapshot.categories), p_plans: cleanPlans(snapshot.budget), p_renames: renames || {},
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
