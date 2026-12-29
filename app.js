import { Engine, todayISO, kindOf, isIncome, isVariable, isInvest, parseRepeat, repeatValue, repeatLabel, repeatDates, ordinal, addDays, ESTIMATED, isEstimated } from './engine.js';
import { Api } from './api.js';
import { demoSnapshot } from './demo.js';
import { starterSnapshot, loadLocal, saveLocal, clearLocal, newId, toCSV, importCSV, toBackup, fromBackup, saveFile } from './data.js';
import { openSetup, loadDraft, clearDraft } from './setup.js';
import { openOutside, isOldSite } from './native.js';
import * as sharing from './sharing.js';
import { money, compact, shortDate, dayTitle, weekRange, esc, catStyle } from './format.js';
import { icon } from './icons.js';
import * as chart from './charts.js';
import * as install from './install.js';
import * as moving from './moving.js';
import * as g from './google.js';
import * as track from './track.js';
import * as lists from './lists.js';
import * as account from './account.js';
import * as accountUI from './account-ui.js';
import { CloudClient } from './cloud.js';

// ───────────────────────────────────────────── state
//
// Where the data can live:
//   local  — on this device (default, free, no account)
//   google — a Google Sheet in the user's Drive, signed in with Google
//   sheet  — a Google Sheet through the user's own Apps Script link (advanced)
//   cloud  — the Hesab account (Supabase), synced across devices
//   demo   — sample data, never saved

const LS = { mode: 'hesab.mode', url: 'hesab.url', token: 'hesab.token', cache: 'hesab.snapshot', synced: 'hesab.synced', queue: 'hesab.queue', cloudUser: 'hesab.cloudUser', cloudBudget: 'hesab.cloudBudget' };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

const state = {
  snapshot: null,
  engine: null,
  tab: 'insights',
  settingsPage: 'home',
  week: 1,
  month: 0,
  insights: 'month',
  insightCarry: store.get('hesab.insightCarry') === '1',
  monthCarry: store.get('hesab.monthCarry') === '1',
  paceSelection: null,
  filter: 'all',
  search: '',
  syncing: false,
  synced: store.get(LS.synced),
};

const mode = () => store.get(LS.mode);
const isDemo = () => mode() === 'demo';
const isLocal = () => mode() === 'local';
const isGoogle = () => mode() === 'google';
const isCloud = () => mode() === 'cloud';
const isRemote = () => mode() === 'sheet' || isGoogle() || isCloud();
/** Data sources whose changes wait on the phone (offline or signed out) and are sent later. */
const isQueued = () => isGoogle() || isCloud();
/** Signed in to the data source, so changes can be sent now. */
const canSend = () => (isGoogle() ? g.hasToken() : isCloud() ? account.signedIn() && account.userId() === store.get(LS.cloudUser) : true);
const canEditCategories = () => isLocal() || isDemo() || (isCloud() && !isViewOnly()) || (isGoogle() && !!state.snapshot?.sheet?.template);
/** Monthly plans live in Budget column C; the legacy Apps Script backend can't write them. */
const canEditPlans = () => mode() !== 'sheet';
const MAX_SPENDING_CATS = 30; // the sheet's report tabs hold up to 30 spending categories

/** Joined someone's budget as a viewer: changes would be refused, so the app doesn't offer them. */
const VIEW_KEY = (id) => 'hesab.g.view.' + id;
const isViewOnly = () => (isCloud() ? state.snapshot?.share?.role === 'viewer' : isGoogle() && store.get(VIEW_KEY(g.chosenSheet()?.id || '')) === '1');
/** The budget in the Hesab account is used by more than one person. */
const isShared = () => isCloud() && (state.snapshot?.share?.people?.length || 0) > 1;
function viewOnlyStop() { if (!isViewOnly()) return false; toast('You can view this budget but not change it. Ask its owner for edit access.', 'bad'); return true; }

/** Shopping lists follow the budget: in Google Sheet mode they're saved in its "Lists" tab too. */
function wireLists() {
  const c = (isGoogle() || isCloud()) && canSend() ? api() : null;
  lists.setRemote(c ? { pull: () => c.readLists(), push: (rows) => c.writeLists(rows), canWrite: !isViewOnly() } : null);
}

let sheetsClient = null;
let cloudClient = null;
const api = () => {
  if (isCloud()) {
    if (!account.configured()) return null;
    const uid = store.get(LS.cloudUser);
    if (!cloudClient || cloudClient.user !== uid) { cloudClient = new CloudClient(() => state.snapshot, store.get(LS.cloudBudget)); cloudClient.user = uid; }
    return cloudClient;
  }
  if (isGoogle()) {
    const sh = g.chosenSheet();
    if (!sh) return null;
    if (!sheetsClient || sheetsClient.id !== sh.id) sheetsClient = new g.SheetsClient(sh);
    return sheetsClient;
  }
  if (mode() !== 'sheet') return null;
  const url = store.get(LS.url), token = store.get(LS.token);
  return url && token ? new Api(url, token) : null;
};

function setSnapshot(snap, { keepWeek = false } = {}) {
  const wasCurrent = state.engine && state.week === state.engine.currentWeek;
  state.snapshot = snap;
  state.engine = new Engine(snap);
  if (!keepWeek || wasCurrent || !state.week) state.week = state.engine.currentWeek;
  if (!keepWeek || !state.month) state.month = state.engine.currentMonth;
  if (isRemote()) store.set(LS.cache, JSON.stringify(snap));
  if (isLocal() && !saveLocal(snap)) toast('Storage is full. Export a backup in Settings.', 'bad');
}

const categories = () => [...(state.snapshot?.categories || [])].sort((a, b) => a.order - b.order);
const catByName = (n) => categories().find((c) => c.name === n);

function useMode(m, snap) {
  const prev = mode();
  store.set(LS.mode, m);
  if (m !== 'demo') clearDraft(); // a budget is in use: the setup answers have done their job
  if (m !== 'sheet') [LS.url, LS.token].forEach((k) => store.set(k, null));
  if (m !== 'google' && prev === 'google') { g.signOut(); sheetsClient = null; lists.setRemote(null); }
  if (m !== 'cloud' && prev === 'cloud') { cloudClient = null; store.set(LS.cloudUser, null); store.set(LS.cloudBudget, null); lists.setRemote(null); stopWatching(); }
  if (m !== 'cloud') delete snap.share;
  if (prev !== m) store.set(LS.queue, null);
  if (!isRemote()) { [LS.cache, LS.synced, LS.queue].forEach((k) => store.set(k, null)); state.synced = null; }
  setSnapshot(snap);
  render();
  if (prev !== m) track.event('mode-' + m, m);
}

// ───────────────────────────────────────────── offline queue (Google Sheet and Hesab account)
//
// Changes made while signed out or offline are kept on the phone and sent later.

const queue = {
  all() { try { return JSON.parse(store.get(LS.queue)) || []; } catch { return []; } },
  save(q) { store.set(LS.queue, q.length ? JSON.stringify(q) : null); },
  push(op) {
    let q = this.all();
    // An edit or delete of an entry that was never sent just changes the queued add.
    const pendingAdd = op.tx && q.find((o) => o.kind === 'add' && o.tempId === op.tx.id);
    if (pendingAdd && op.kind === 'update') pendingAdd.entry = op.entry;
    else if (pendingAdd && op.kind === 'delete') q = q.filter((o) => o !== pendingAdd);
    else q.push(op);
    this.save(q);
  },
};
const pendingCount = () => queue.all().length;

/** Runs one change against the server and returns a function that applies the server's answer locally. */
async function runOp(client, op) {
  switch (op.kind) {
    case 'add': { const saved = await client.add(op.entry, op.tempId); return (s) => { const i = s.transactions.findIndex((t) => t.id === op.tempId); if (i >= 0) { if (saved) s.transactions[i] = saved; else s.transactions.splice(i, 1); } }; }
    case 'update': { const saved = await client.update(op.tx, op.entry); return (s) => { const i = s.transactions.findIndex((t) => t.id === op.tx.id); if (i >= 0) s.transactions[i] = saved; }; }
    case 'delete': await client.remove(op.tx); return (s) => s.transactions.forEach((t) => { if (t.row > op.tx.row) t.row -= 1; });
    case 'budget': await client.setBudget(op.category, op.value); return null;
    case 'plan': await client.setPlan(op.category, op.value); return null;
    case 'repeat': await client.setRepeat(op.category, op.value); return null;
    case 'categories': await client.saveCategories(state.snapshot, op.renames || {}); return null;
    default: return null;
  }
}

async function flushQueue() {
  const client = api();
  if (!client || !isQueued() || !canSend()) return false;
  let q = queue.all();
  while (q.length) {
    try {
      const apply = await runOp(client, q[0]);
      if (apply) apply(state.snapshot);
      q = q.slice(1); queue.save(q);
    } catch (e) {
      if (e.code === 'auth' || e.code === 'network') return false;
      toast(`Couldn't sync a change: ${e.message}`, 'bad');
      q = q.slice(1); queue.save(q);
    }
  }
  return true;
}

// ───────────────────────────────────────────── sync

async function refresh({ quiet = false } = {}) {
  if (!mode()) return;
  if (isLocal()) { const s = loadLocal(); if (s) setSnapshot(s, { keepWeek: true }); render(); autoAdd(); return; }
  if (isDemo()) { if (!state.snapshot) setSnapshot(demoSnapshot()); render(); return; }
  const client = api();
  if (!client || state.syncing) return;
  if (isQueued() && !canSend()) { render(); return; }
  state.syncing = true; renderChrome();
  let ok = false;
  try {
    if (isQueued()) await flushQueue();
    const snap = await client.bootstrap();
    setSnapshot(snap, { keepWeek: true });
    state.synced = new Date().toISOString();
    store.set(LS.synced, state.synced);
    ok = true;
  } catch (e) {
    if (e.code === 'nobudget' && isCloud()) { state.syncing = false; lostBudget(); return; }
    if (!quiet || !state.snapshot) toast(e.message, 'bad');
  } finally {
    state.syncing = false;
    render();
  }
  if (ok && isGoogle()) { autoAdd(); wireLists(); offerJoined(); g.rememberAccount().catch(() => {}); }
  if (ok && isCloud()) { store.set(LS.cloudBudget, state.snapshot.share.id); autoAdd(); wireLists(); watchBudget(); }
}

// ───────────────────────────────────────────── live updates from the other people in a shared budget

let watcher = null, watching = '', changeTimer = null, sending = 0;
function stopWatching() { watcher?.stop(); watcher = null; watching = ''; clearTimeout(changeTimer); }

/** Listens for changes to the open budget and for invitations, while someone is signed in. */
function watchBudget() {
  if (!account.signedIn()) { stopWatching(); return; }
  const client = isCloud() && canSend() ? api() : new CloudClient(() => state.snapshot);
  const key = `${account.userId()}|${client.budgetId || ''}`;
  if (watcher && watching === key) return;
  stopWatching();
  watching = key;
  try { watcher = client.watch({ onChange: () => budgetChanged(), onInvite: () => checkInvites() }); } catch { watching = ''; }
}

/** Reloads soon, but not while this phone is saving or someone is typing in the page. */
function budgetChanged(wait = 700) {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    if (!isCloud() || document.visibilityState !== 'visible') return; // coming back to the app reloads anyway
    if (sending || state.syncing || document.activeElement?.closest?.('#view input, #view textarea, #view select')) { budgetChanged(1500); return; }
    refresh({ quiet: true });
  }, wait);
}

// Where live updates can't connect (some networks block them), look once a minute instead.
setInterval(async () => {
  if (document.visibilityState !== 'visible' || !navigator.onLine || !account.signedIn() || watcher?.live()) return;
  checkInvites();
  if (!isShared() || !canSend() || sending || state.syncing) return;
  try { if (await api().changed()) budgetChanged(0); } catch {}
}, 60000);

/** The budget was deleted, or its owner removed this person. */
async function lostBudget() {
  toast('You no longer have access to that budget.', 'bad');
  store.set(LS.queue, null); // what was waiting belongs to that budget
  await openBudget(null);
}

/** No budget is left in the account: back to the one kept on this device, or set one up. */
function backToDevice() {
  const local = loadLocal();
  forgetCloudBudget();
  if (!local) { connectCloud(); return; }
  useMode('local', local);
  returnLists();
  render();
  watchBudget();
}

async function mutate(optimistic, op, successMsg) {
  if (viewOnlyStop()) return null;
  const before = structuredClone(state.snapshot);
  optimistic(state.snapshot);
  setSnapshot(state.snapshot, { keepWeek: true });
  render();
  const client = api();
  if (!client) { if (successMsg) toast(successMsg); return true; }
  if (isQueued() && (!canSend() || pendingCount())) {
    queue.push(op); render();
    toast(canSend() ? 'Saved · syncing…' : 'Saved on this phone · sign in to sync');
    if (canSend()) refresh({ quiet: true });
    return true;
  }
  sending++;
  try {
    const apply = await runOp(client, op);
    if (apply) { apply(state.snapshot); setSnapshot(state.snapshot, { keepWeek: true }); render(); }
    if (successMsg) toast(successMsg);
    return true;
  } catch (e) {
    if (isQueued() && (e.code === 'auth' || e.code === 'network')) {
      queue.push(op); render();
      toast(e.code === 'auth' ? 'Saved on this phone · sign in to sync' : 'Saved on this phone · will sync when online');
      return true;
    }
    setSnapshot(before, { keepWeek: true });
    render();
    toast(e.message, 'bad');
    return false;
  } finally { sending--; }
}

function addEntry(entry, { quiet = false, id = null } = {}) {
  const meta = catByName(entry.category) || {};
  // Entries in the Hesab account get their final id right away; Sheets give theirs when the row is written.
  const remote = !!api() && !isCloud();
  const tempId = isCloud() ? id || crypto.randomUUID() : remote ? 'pending-' + Date.now() : newId();
  const temp = { row: remote ? -1 : 0, id: tempId, timestamp: new Date().toISOString(), date: entry.date, amount: entry.amount,
    type: meta.type || 'Expense', expenseType: meta.expenseType || '', category: entry.category, note: entry.note, ...(isCloud() ? { by: account.userId() || '' } : {}) };
  return mutate((s) => s.transactions.push(temp), { kind: 'add', entry, tempId }, quiet ? null : `Saved · ${entry.category} ${money(entry.amount)}`);
}

function updateEntry(tx, entry) {
  const meta = catByName(entry.category) || {};
  return mutate(
    (s) => { const t = s.transactions.find((x) => x.id === tx.id); Object.assign(t, entry, { type: meta.type || t.type, expenseType: meta.expenseType || t.expenseType }); },
    { kind: 'update', tx: structuredClone(tx), entry }, 'Updated',
  );
}

/** An entry that is being written to the sheet right now can't be changed until it lands. */
function stillSending(tx) {
  if (!tx || tx.row >= 0 || !String(tx.id).startsWith('pending-')) return false;
  if (queue.all().some((o) => o.kind === 'add' && o.tempId === tx.id)) return false;
  toast('Still saving this entry. Try again in a moment.', 'bad');
  return true;
}

function deleteEntry(tx) {
  if (isEstimated(tx) || tx.note === 'Repeating') rememberSkipped(tx);
  return mutate((s) => { s.transactions = s.transactions.filter((t) => t.id !== tx.id); }, { kind: 'delete', tx: structuredClone(tx) }, 'Deleted');
}

function setTarget(category, value) {
  return mutate(
    (s) => { const b = s.budget.find((x) => x.category === category); if (b) b.weeklyTarget = value; else s.budget.push({ category, weeklyTarget: value, monthlyPlan: 0 }); },
    { kind: 'budget', category, value }, null,
  );
}

function setPlan(category, value) {
  return mutate(
    (s) => { const b = s.budget.find((x) => x.category === category); if (b) b.monthlyPlan = value; else s.budget.push({ category, weeklyTarget: 0, monthlyPlan: value }); },
    { kind: 'plan', category, value }, null,
  );
}

/** The same on every phone, so two people's phones record a repeating entry only once. */
const autoId = (category, date) => `auto-${date}-${[...category].reduce((h, ch) => Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0, 2166136261).toString(36)}`;
const canAutoAdd = () => isLocal() || (isCloud() && !isViewOnly()) || (isGoogle() && !isViewOnly());
let autoRunning = false;
/** Repeating bills and income are recorded by themselves on their dates in the current month.
 *  A date counts as done when the month already has an entry for that category near it (monthly: any entry). */
async function autoAdd() {
  if (autoRunning || !canAutoAdd() || !state.engine) return;
  const e = state.engine, today = todayISO(), ym = today.slice(0, 7);
  const prev = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 2, 15);
  const prevYm = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  const skipped = skippedSet();
  const adds = [];
  const missing = (c, r, month, upTo) => {
    const have = state.snapshot.transactions.filter((t) => t.category === c.name && t.date.slice(0, 7) === month).map((t) => t.date);
    const out = [];
    for (const d of repeatDates(r, month).filter((x) => x <= upTo)) {
      if (r.kind === 'month') { if (!have.length) out.push(d); continue; }
      const i = have.findIndex((x) => Math.abs((new Date(x) - new Date(d)) / 86400000) <= Math.min(6, r.every * 7 - 1));
      if (i >= 0) have.splice(i, 1); else out.push(d);
    }
    return out.filter((d) => !skipped.has(`${c.name}|${d}`));
  };
  for (const c of categories()) {
    const r = e.repeats[c.name];
    if (isVariable(c) || !r) continue;
    // This month: fixed amounts are recorded on their dates. Changing amounts wait for the user.
    if (!r.varies && e.plans[c.name] > 0) for (const d of missing(c, r, ym, today)) adds.push({ c, d, amount: e.plans[c.name], note: 'Repeating' });
    // Last month ended without them: fill in a best guess and flag it so the user checks it.
    if (r.since && r.since <= prevYm) {
      for (const d of missing(c, r, prevYm, '9999')) {
        const amount = r.varies ? lastAmount(c.name, prevYm) || e.plans[c.name] || e.typical(c.name, prevYm) : e.plans[c.name];
        if (amount > 0) adds.push({ c, d, amount, note: ESTIMATED });
      }
    }
  }
  if (!adds.length) return;
  autoRunning = true;
  try {
    for (const a of adds) await addEntry({ amount: a.amount, category: a.c.name, date: a.d, note: a.note }, { quiet: true, id: autoId(a.c.name, a.d) });
    const est = adds.filter((a) => a.note === ESTIMATED);
    toast(est.length ? `${est.length} missed ${est.length === 1 ? 'entry was' : 'entries were'} filled in for last month. Please check them.` : `Added: ${[...new Set(adds.map((a) => a.c.name))].join(', ')}`, est.length ? 'bad' : undefined);
  } finally { autoRunning = false; }
}

/** The most recent amount recorded for a category before a month. */
function lastAmount(category, beforeYm) {
  const t = newestFirst().find((x) => x.category === category && x.date.slice(0, 7) < beforeYm && !isEstimated(x));
  return t ? t.amount : 0;
}

// Auto-filled entries the user deleted (it really wasn't paid) are remembered so they aren't filled in again.
const SKIP_KEY = 'hesab.skipped';
const skippedSet = () => { try { return new Set(JSON.parse(store.get(SKIP_KEY)) || []); } catch { return new Set(); } };
function rememberSkipped(t) {
  const set = skippedSet(); set.add(`${t.category}|${t.date}`);
  store.set(SKIP_KEY, JSON.stringify([...set].slice(-300)));
}

/** One tap: record one payment of a bill (or one income) at its planned amount. */
function markPaid(category, ym) {
  const e = state.engine, today = todayISO();
  const amount = e.plans[category] || 0;
  const dates = repeatDates(e.repeats[category], ym);
  if (e.repeats[category]?.varies || !amount) {
    // the amount is different each time: open a new entry for this bill with the date filled in, ready for the amount
    const date = today.slice(0, 7) === ym ? today : dates[0] || `${ym}-01`;
    entrySheet(null, { category, date });
    return;
  }
  const days = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  const have = state.snapshot.transactions.filter((t) => t.category === category && t.date.slice(0, 7) === ym).length;
  const date = today.slice(0, 7) === ym ? today : dates[have] || dates[0] || `${ym}-${String(days).padStart(2, '0')}`;
  addEntry({ amount, category, date, note: '' });
}

/** Category edits: on this device, or in a sheet that Hesab created (its Categories tab is rewritten). */
function syncCategories(renames = {}) {
  if (!isGoogle() && !isCloud()) return;
  mutate(() => {}, { kind: 'categories', renames }, null);
}

function saveCategory(oldName, { name, kind, target, plan, repeat = '' }) {
  if (isViewOnly()) return 'You can view this budget but not change it.';
  const s = state.snapshot;
  name = name.trim();
  if (!name) return 'Give the category a name.';
  if (name !== oldName && s.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) return 'A category with that name already exists.';
  const spendingAfter = s.categories.filter((c) => c.name !== oldName && isVariable(c)).length + (kind === 'variable' ? 1 : 0);
  if (isGoogle() && spendingAfter > MAX_SPENDING_CATS) return `Your sheet's reports hold up to ${MAX_SPENDING_CATS} spending categories.`;
  const type = kind === 'income' ? 'Income' : 'Expense';
  const expenseType = kind === 'income' ? '' : kind === 'fixed' ? 'Fixed' : kind === 'invest' ? 'Invest' : 'Variable';
  let cat = s.categories.find((c) => c.name === oldName);
  if (!cat) { cat = { order: Math.max(0, ...s.categories.map((c) => c.order)) + 1 }; s.categories.push(cat); }
  Object.assign(cat, { name, type, expenseType });
  for (const t of s.transactions) if (oldName && t.category === oldName) Object.assign(t, { category: name, type, expenseType });
  s.budget = s.budget.filter((b) => b.category !== oldName && b.category !== name);
  const weeklyTarget = kind === 'variable' ? Math.max(0, Number(target) || 0) : 0;
  const monthlyPlan = kind !== 'variable' ? Math.max(0, Number(plan) || 0) : 0;
  const rep = kind !== 'variable' && (monthlyPlan > 0 || parseRepeat(repeat)?.varies) ? repeatValue(parseRepeat(repeat)) : '';
  if (weeklyTarget || monthlyPlan || rep || kind === 'variable') s.budget.push({ category: name, weeklyTarget, monthlyPlan, repeat: rep });
  setSnapshot(s, { keepWeek: true });
  render();
  syncCategories(oldName && oldName !== name ? { [oldName]: name } : {});
  autoAdd();
  return null;
}

function deleteCategory(name, moveTo = null) {
  const s = state.snapshot;
  const target = moveTo && s.categories.find((c) => c.name === moveTo);
  if (target) {
    for (const t of s.transactions) if (t.category === name) Object.assign(t, { category: target.name, type: target.type, expenseType: target.expenseType });
  }
  s.categories = s.categories.filter((c) => c.name !== name);
  s.budget = s.budget.filter((b) => b.category !== name);
  setSnapshot(s, { keepWeek: true });
  render();
  syncCategories(target ? { [name]: target.name } : {});
}

// ───────────────────────────────────────────── Google: connect flows

/** Called after the user is signed in: pick an existing sheet, or create a new one. */
async function googleConnect(how, starter = null) {
  if (!g.hasToken()) { g.signIn({ after: how }); return; }
  if (how === 'pick') { existingSheetChooser(); return; }
  try {
    // The budget in use moves as it is; someone new answers the setup questions first.
    const here = (isLocal() || isCloud()) && state.snapshot ? structuredClone(state.snapshot) : null;
    starter ||= here;
    if (!starter) { closeSheet(true); setUpBudget((snap) => googleConnect('create', snap)); return; }
    if (isCloud() && pendingCount() && !confirm(`${pendingCount()} change(s) haven't reached your Hesab account yet. They can be copied to your new sheet, but not to your account. Continue?`)) return;
    toast('Creating your Hesab sheet…');
    const sheet = await g.createSheet(starter);
    const n = here?.transactions.length || 0;
    if (n && confirm(`Copy your ${n} ${n === 1 ? 'entry' : 'entries'} into your new Google Sheet?${isCloud() ? ' They stay in your Hesab account too.' : ''}`)) {
      await new g.SheetsClient(sheet).addMany(here.transactions.sort((a, b) => (a.date < b.date ? -1 : 1)));
    }
    await connectTo(sheet);
  } catch (e) {
    toast(e.message, 'bad');
  }
}

/** Opens a sheet Hesab has access to and switches the app to it. */
async function connectTo(sheet, { fromLink = false, join = false } = {}) {
  try {
    toast('Opening your sheet…');
    const snap = await new g.SheetsClient(sheet).bootstrap();
    g.setChosenSheet(sheet);
    sheetsClient = null;
    queue.save([]);
    useMode('google', snap);
    state.synced = new Date().toISOString(); store.set(LS.synced, state.synced);
    closeSheet(); render(); wireLists();
    toast(`Connected to “${snap.sheet.title}” · ${snap.transactions.length} entries`);
    return true;
  } catch (e) {
    // No access yet: go straight to the step that gives it, instead of only reporting an error.
    if (e.code === 'access' && join) joinSheet(install.isNativeApp() && confirmedOutside !== sheet.id ? 'confirm' : 'failed');
    else if (e.code === 'access' && fromLink) {
      store.set(JOIN_KEY, JSON.stringify({ id: sheet.id, view: false }));
      joinSheet(install.isNativeApp() ? 'confirm' : 'link');
    } else toast(e.message, 'bad');
    if (e.code === 'format') googleSheetChooser();
    return false;
  }
}

/** Existing sheet: sheets Hesab can already open, a pasted link, or Google's Drive picker where it works. */
function existingSheetChooser() {
  openSheet(`
    <div class="sheet-h"><button class="txt-btn" id="gBack">Back</button><b>Your sheet</b><button class="txt-btn" data-close>Cancel</button></div>
    <div class="sheet-scroll">
      <h3 class="grp">Sheets Hesab can open</h3>
      <div class="card src-list" id="gList"><p class="empty">Looking in your Drive…</p></div>
      <h3 class="grp">Paste a sheet or invitation link</h3>
      <div class="share-row"><input class="share-url" id="gLink" type="url" inputmode="url" placeholder="Sheet link, or the link from an invitation email" aria-label="Google Sheet or invitation link"><button class="ghost" id="gOpen">Open</button></div>
      ${install.isNativeApp() ? '<p class="hint">Someone shared a budget with you? Paste its link above. You only do this once.</p>'
        : '<button class="ghost" id="gBrowse">Browse Google Drive</button>\n      <p class="hint">Someone shared a budget with you? Paste its link above, or find it with Browse Google Drive. You only do this once.</p>'}
    </div>`, {
    cls: 'tall',
    async onMount(wrap) {
      $('#gBack', wrap).addEventListener('click', () => googleSheetChooser());
      $('#gOpen', wrap).addEventListener('click', () => {
        const raw = $('#gLink', wrap).value.trim();
        const inv = g.parseInvite(raw);
        if (!inv) { toast('That doesn’t look like a Google Sheets link.', 'bad'); return; }
        // An invitation link (…?join=ID) pasted into the installed app: join that budget.
        if (/[?&]join=/.test(raw)) { store.set(JOIN_KEY, JSON.stringify(inv)); joinSheet(); return; }
        connectTo({ id: inv.id, name: 'Google Sheet' }, { fromLink: true });
      });
      $('#gBrowse', wrap)?.addEventListener('click', async () => {
        // iPhone Safari blocks the pop-up chooser, so there Google's full-page one is used.
        if (!g.pickerWorks()) { g.signIn({ after: 'browse', pick: true }); return; }
        try { const sheet = await g.pickSheet(); if (sheet) connectTo(sheet); } catch (e) { toast(e.message, 'bad'); }
      });
      const list = $('#gList', wrap);
      try {
        const [own, joined] = await Promise.all([g.listAppSheets(), g.readJoined().catch(() => [])]);
        const files = [...joined.filter((b) => !own.some((f) => f.id === b.id)).map((b) => ({ id: b.id, name: b.name, shared: true, view: b.view })), ...own];
        list.innerHTML = files.length
          ? files.map((f) => `<button class="src" data-id="${esc(f.id)}" data-name="${esc(f.name)}" ${f.shared ? `data-shared="1" data-view="${f.view ? 1 : ''}"` : ''}><span class="src-ic">${icon(f.shared ? 'user' : 'list', 20)}</span><span class="src-t"><b>${esc(f.name)}</b><small>${f.shared ? `Shared with you${f.view ? ' · view only' : ''}` : `Edited ${esc(shortDate(f.modified.slice(0, 10)))}`}</small></span>${icon('right', 16)}</button>`).join('')
          : '<p class="empty">No sheets yet. Create one or paste a link.</p>';
        list.querySelectorAll('.src').forEach((b) => b.addEventListener('click', () => {
          if (b.dataset.shared) {
            store.set(JOIN_KEY, JSON.stringify({ id: b.dataset.id, view: !!b.dataset.view }));
            finishJoin();
            return;
          }
          connectTo({ id: b.dataset.id, name: b.dataset.name });
        }));
      } catch (e) {
        list.innerHTML = `<p class="empty">${esc(e.message)}</p>`;
      }
    },
  });
}

// ───────────────────────────────────────────── sharing a budget

const sharingApp = {
  openSheet: (...a) => openSheet(...a), closeSheet: (...a) => closeSheet(...a), toast: (...a) => toast(...a),
  client: () => (isCloud() && canSend() ? api() : new CloudClient(() => state.snapshot)),
  budgetId: () => state.snapshot?.share?.id || api()?.budgetId,
  connect: () => { sessionStorage.setItem(WANT_SHARE, String(Date.now())); connectCloud(); },
  open: (id) => openBudget(id),
  accept: (invite) => acceptInvite(invite),
  decline: async (invite) => { try { await sharingApp.client().answer(invite.id, false); toast('Invitation declined'); } catch (e) { toast(e.message, 'bad'); } },
  startOwn: () => { if (sentEverything()) { closeSheet(true); const uid = account.userId(), client = new CloudClient(() => state.snapshot); setUpBudget((snap) => { leaveLists(); uploadThenFinish(client, uid, snap, { replace: false }); }); } },
};
const WANT_SHARE = 'hesab.wantShare'; // "sign in, then share": survives the trip to a sign-in page

function shareSheet() {
  if (isDemo()) { toast('Start your own budget first, then share it.', 'bad'); return; }
  if (isCloud() && !canSend()) { accountUI.openAuth('signin'); return; }
  sharing.sharingSheet(sharingApp, { connected: isCloud() });
}

/** Changes that haven't reached the account belong to the open budget, so it can't be left yet. */
function sentEverything() {
  if (!isCloud() || !pendingCount()) return true;
  toast('Some changes are still waiting to sync. Try again when you are online.', 'bad');
  refresh({ quiet: true });
  return false;
}

// Shopping lists belong to a budget. Lists that were only on this device are put aside while someone
// else's budget is open, so they don't end up in it, and come back with the person's own budget.
const KEPT_LISTS = 'hesab.lists.kept';
function leaveLists() {
  if (!isCloud() && lists.exportData().length) store.set(KEPT_LISTS, JSON.stringify(lists.exportData()));
  lists.forget();
}
function returnLists() {
  try { lists.importData(JSON.parse(store.get(KEPT_LISTS))); } catch {}
  store.set(KEPT_LISTS, null);
}

/** Opens another budget of this account (null: the person's own, or whichever is left). */
async function openBudget(id) {
  if (!sentEverything()) return;
  const uid = account.userId(), client = new CloudClient(() => state.snapshot, id);
  if (!id) {
    let all;
    try { all = await client.list(); } catch (e) { toast(e.message, 'bad'); return; }
    client.budgetId = (all.find((b) => b.mine) || all[0])?.id || null;
    if (!client.budgetId) { backToDevice(); return; }
  }
  await finishCloud(client, uid, { switching: true });
}

async function acceptInvite(invite) {
  if (!sentEverything()) return;
  if (isGoogle() && pendingCount() && !confirm(`${pendingCount()} change(s) haven't reached your Google Sheet yet and will be lost. Continue?`)) return;
  const uid = account.userId(), client = new CloudClient(() => state.snapshot);
  busySheet('Joining…');
  try { client.budgetId = await client.answer(invite.id, true); } catch (e) { closeSheet(); toast(e.message, 'bad'); return; }
  await finishCloud(client, uid, { switching: true });
}

/** Shows an invitation as soon as there is one; each is shown by itself only once. */
const INVITES_SEEN = 'hesab.invitesSeen';
let inviteCount = 0;
async function checkInvites({ asked = false } = {}) {
  if (!account.signedIn()) return false;
  let list;
  try { list = await sharingApp.client().invites(); } catch (e) { if (asked) toast(e.message, 'bad'); return false; }
  if (inviteCount !== list.length) { inviteCount = list.length; if (state.tab === 'settings' && mode() && !document.activeElement?.closest?.('#view input')) render(); }
  const seen = (() => { try { return JSON.parse(store.get(INVITES_SEEN)) || []; } catch { return []; } })();
  const next = asked ? list[0] : list.find((i) => !seen.includes(i.id));
  // Nothing else that is open is interrupted, except the screen that is waiting for exactly this.
  if (!next || (!asked && document.querySelector('.sheet-wrap, .setup') && !document.querySelector('.sheet-wrap #joGo'))) return false;
  store.set(INVITES_SEEN, JSON.stringify([...seen.filter((x) => x !== next.id), next.id].slice(-30)));
  sharing.invitationSheet(sharingApp, next, { note: inviteNote() });
  return true;
}
const inviteNote = () => (isLocal() && state.snapshot?.transactions.length ? 'The budget on this device stays saved here.' : isCloud() && state.snapshot?.share?.mine ? 'Your own budget stays in your account; you can switch any time.' : '');

/** "Join a budget someone shared with me". */
async function joinShared() {
  if (account.signedIn() && await checkInvites({ asked: true })) return;
  if (!account.configured()) { joinPaste(); return; }
  sharing.joinSheet(sharingApp, {
    signIn: () => { sessionStorage.setItem(WANT_JOIN, String(Date.now())); accountUI.openAuth('signin'); },
    check: async () => { if (!(await checkInvites({ asked: true }))) toast('Nothing yet. It appears here as soon as they invite you.', 'bad'); },
    oldLink: () => joinPaste(),
  });
}
const WANT_JOIN = 'hesab.wantJoin';
const askedRecently = (key) => Date.now() - Number(sessionStorage.getItem(key) || 0) < 30 * 60000;

/** Invitee side: a ?join= link was opened. */
const JOIN_KEY = 'hesab.join';
const pendingJoin = () => { try { return JSON.parse(store.get(JOIN_KEY)); } catch { return null; } };

// The phone app can't show Google's "choose this sheet" page, so a sheet that the app didn't create is confirmed
// once on the website; Google then lets the app open it too, with the same account.
let confirmedOutside = null; // id of the sheet whose page was opened this way

/** why: '' (invited), 'link' (a pasted sheet link), 'confirm' (phone app: the website step is needed),
 *  'cancelled' or 'failed' (came back without access).
 *  j.app: the store app sent the person to this website to confirm the sheet for it. */
function joinSheet(why = '') {
  const j = pendingJoin(); if (!j) return;
  if (!j.app && isGoogle() && g.chosenSheet()?.id === j.id) { store.set(JOIN_KEY, null); toast('You\'re already on this budget.'); return; }
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>${j.app ? 'Hesab app' : why === 'confirm' ? 'Your sheet' : 'Shared budget'}</b><button class="txt-btn" id="jLater">Not now</button></div>
    <div class="install-hero"><span class="g-badge">${icon('user', 30)}</span>
      <p>${j.app ? `${why === 'cancelled' ? 'Not confirmed yet. ' : ''}Let the Hesab app open this sheet: use the <b>same Google account</b> as in the app and select the sheet.`
        : why === 'failed' ? 'That Google account can\'t open this budget. Choose the <b>account the invitation was sent to</b>, or ask the owner to invite you again.'
        : why === 'cancelled' ? 'Not connected yet. If Google showed no sheet, choose the <b>account the invitation was sent to</b>.'
        : why === 'confirm' ? 'One last step: confirm this sheet in your browser with the <b>same Google account</b>, then come back here.'
        : why === 'link' ? 'One last step: confirm this sheet with Google, using the <b>account that can open it</b>.'
        : `Someone shared a Hesab budget with you${j.view ? ' to view' : ''}. Use the <b>Google account the invitation was sent to</b>.`}</p></div>
    <button class="primary" id="jGo">${why === 'confirm' ? 'Confirm in browser' : j.app ? 'Continue with Google' : why === 'failed' || why === 'cancelled' ? 'Try again with Google' : 'Join with Google'}</button>
    ${!install.isNativeApp() && !j.app && (why === 'failed' || why === 'cancelled') ? '<button class="txt-btn center" id="jWide">Still not working? Connect another way</button>' : ''}
    <p class="hint center">${install.isNativeApp() ? 'You only do this once for each sheet.' : 'Google shows you this one sheet: select it and you\'re in.'} Hesab can't see your other files.${!j.app && isLocal() && state.snapshot?.transactions.length ? ' Your entries on this phone stay here; the app will show the shared budget.' : ''}</p>`, {
    onMount(wrap) {
      $('#jLater', wrap).addEventListener('click', () => { store.set(JOIN_KEY, null); closeSheet(); });
      $('#jGo', wrap).addEventListener('click', () => {
        if (install.isNativeApp() && (why === 'confirm' || why === 'failed')) { confirmedOutside = j.id; openOutside(g.confirmLink(j.id)); return; }
        g.signIn({ after: j.app ? 'app' : 'join', pick: true, file: j.id });
      });
      $('#jWide', wrap)?.addEventListener('click', () => {
        if (confirm('Google will ask to let Hesab open all your Google Sheets and may show a warning. If there is a checkbox for Google Sheets, tick it. Hesab only uses this budget. Continue?')) g.signIn({ after: 'join', sheets: true });
      });
    },
  });
}

/** The sheet was confirmed for the store app: nothing changes on this website. */
function confirmedForApp() {
  store.set(JOIN_KEY, null);
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>Hesab app</b><button class="txt-btn" data-close>Done</button></div>
    <div class="install-hero"><span class="g-badge">${icon('check', 30)}</span>
      <p>Done. Go back to the <b>Hesab app</b>: your sheet opens there.</p></div>`);
}

/** Home Screen app: a budget joined in Safari shows up here once, as an offer to switch to it. */
let joinedChecked = false;
async function offerJoined() {
  if (joinedChecked || document.querySelector('.sheet-wrap')) return;
  joinedChecked = true;
  const seen = (() => { try { return JSON.parse(store.get('hesab.joinedSeen')) || []; } catch { return []; } })();
  const list = await g.readJoined().catch(() => []);
  const cur = g.chosenSheet()?.id;
  const b = list.find((x) => x.id !== cur && !seen.includes(x.id));
  if (!b) return;
  store.set('hesab.joinedSeen', JSON.stringify([...seen, b.id].slice(-20)));
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>Shared budget</b><button class="txt-btn" data-close>Not now</button></div>
    <div class="install-hero"><span class="g-badge">${icon('user', 30)}</span>
      <p>You joined <b>${esc(b.name)}</b>${b.view ? ' (view only)' : ''}. Use it on this phone?</p></div>
    <button class="primary" id="jSwitch">Switch to ${esc(b.name)}</button>
    <p class="hint center">You can switch back any time in Settings → Use a different sheet.</p>`, {
    onMount(wrap) {
      $('#jSwitch', wrap).addEventListener('click', () => {
        store.set(JOIN_KEY, JSON.stringify({ id: b.id, view: !!b.view }));
        finishJoin();
      });
    },
  });
}

/** For an app already on the Home Screen: invitation links open in Safari, so paste the link here instead. */
function joinPaste() {
  openSheet(`
    <div class="sheet-h"><button class="txt-btn" data-back>Back</button><b>Join a shared budget</b><span style="width:56px"></span></div>
    <p class="hint">Copy the invitation link you were sent (press and hold it, then <b>Copy</b>). A Google Sheets link works too.</p>
    ${navigator.clipboard?.readText ? '<button class="primary" id="jClip">Paste and join</button>' : ''}
    <div class="share-row"><input class="share-url" id="jLink" type="url" inputmode="url" placeholder="https://…?join=…" aria-label="Invitation link"><button class="primary small" id="jPaste">Join</button></div>
    <p class="hint">Your entries on this phone stay here; the app switches to the shared budget.</p>`, {
    onMount(wrap) {
      wrap.querySelector('[data-back]').addEventListener('click', () => joinShared());
      const use = (raw) => {
        const inv = g.parseInvite(raw);
        if (!inv) { toast('That isn\'t an invitation link. Copy the link you were sent and try again.', 'bad'); return; }
        store.set(JOIN_KEY, JSON.stringify(inv));
        joinSheet();
      };
      $('#jPaste', wrap).addEventListener('click', () => use($('#jLink', wrap).value));
      $('#jClip', wrap)?.addEventListener('click', async () => {
        let text;
        try { text = await navigator.clipboard.readText(); }
        catch { toast('Paste the link in the box below instead.', 'bad'); $('#jLink', wrap).focus(); return; }
        use(text);
      });
    },
  });
}

async function finishJoin() {
  const j = pendingJoin(); if (!j) return;
  if (!g.hasToken()) { joinSheet(); return; }
  // Google knows whether this account may edit; the link's own "view" mark is only used when it can't say.
  j.view = await g.canEdit(j.id).then((can) => !can, () => j.view);
  store.set(VIEW_KEY(j.id), j.view ? '1' : null);
  const ok = await connectTo({ id: j.id, name: 'Shared budget' }, { join: true });
  if (ok) {
    store.set(JOIN_KEY, null); track.event('joined', mode());
    g.saveJoined({ id: j.id, name: state.snapshot?.sheet?.title || 'Shared budget', view: j.view }).catch(() => {});
    if (install.isStandalone()) return;
    // Opened in Safari from the email: tell them the Home Screen app will pick it up.
    setTimeout(() => openSheet(`
      <div class="sheet-h"><span style="width:56px"></span><b>You're in</b><button class="txt-btn" data-close>Done</button></div>
      <div class="install-hero"><span class="g-badge">${icon('check', 30)}</span>
        <p>You joined <b>${esc(state.snapshot?.sheet?.title || 'the shared budget')}</b>. Already have Hesab on your Home Screen? Open it there: it will offer this budget after you sign in with Google.</p></div>`), 600);
  }
}

function googleSheetChooser() {
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>Google Sheet</b><button class="txt-btn" data-close>Cancel</button></div>
    <div class="install-hero"><span class="g-badge">${icon('sync', 30)}</span>
      <p>Your budget lives in a Google Sheet in <b>your</b> Drive and syncs across your devices. Hesab can only open the sheet you choose.</p></div>
    <button class="primary" id="gCreate">Create a new Hesab sheet</button>
    <button class="ghost" id="gPick">Use a sheet I already have</button>
    <p class="hint center">An existing sheet needs Ledger, Categories and Budget tabs.</p>`, {
    onMount(wrap) {
      $('#gCreate', wrap).addEventListener('click', () => googleConnect('create'));
      $('#gPick', wrap).addEventListener('click', () => googleConnect('pick'));
    },
  });
}

// ───────────────────────────────────────────── chrome

const $ = (s, el = document) => el.querySelector(s);
const view = () => $('#view');

function renderChrome() {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const s = $('#syncBtn');
  if (s) s.classList.toggle('spin', state.syncing);
  renderTabPerson();
}

/** Signed in to a Hesab account: the Settings tab shows the person's photo, or their initials when there is
 *  no photo (or it hasn't loaded, as when offline). Signed out, it shows the drawn icon. */
function renderTabPerson() {
  const tab = $('.tab[data-tab="settings"]'), u = account.user();
  const initials = u ? account.initials(u.name, u.email) : '';
  const key = u ? `${initials} ${u.photo}` : '';
  if ((tab.dataset.person || '') === key) return;
  tab.dataset.person = key;
  $('.tab-person', tab)?.remove();
  tab.setAttribute('aria-label', u ? `Settings, signed in as ${u.name || u.email}` : 'Settings');
  if (!u) return;
  const mark = Object.assign(document.createElement('span'), { className: 'tab-person', textContent: initials });
  tab.prepend(mark);
  if (!u.photo) return;
  const img = Object.assign(new Image(26, 26), { alt: '', referrerPolicy: 'no-referrer' });
  img.onload = () => mark.replaceChildren(img);
  img.src = u.photo;
}

function render() {
  document.body.classList.toggle('onboarding', !mode());
  if (!mode()) { view().innerHTML = welcomeView(); view().dataset.tab = 'welcome'; return; }
  if (!state.engine) return;
  renderChrome();
  document.body.classList.toggle('on-lists', state.tab === 'lists');
  document.body.classList.toggle('view-only', isViewOnly());
  const html = state.tab === 'activity' ? activityView() : state.tab === 'lists' ? lists.view(header) : state.tab === 'settings' ? null : insightsView();
  if (state.tab === 'settings') settingsSheet({ asPage: true, page: state.settingsPage });
  else view().innerHTML = html;
  view().dataset.tab = state.tab;
  renderInstallBanner();
}

function renderInstallBanner() {
  $('.install-banner')?.remove();
  if (!mode() || isDemo()) return;
  const html = isOldSite() ? moving.bannerHTML() : install.installBannerHTML();
  if (html) document.body.insertAdjacentHTML('beforeend', html);
}
install.onInstallChange(() => renderInstallBanner());

/** Saves a file and says how it went. False when it was cancelled or failed. */
async function saveAndTell(name, text, mime, done) {
  try {
    if (!await saveFile(name, text, mime)) return false;
    toast(done); return true;
  } catch { toast('The file was not saved. Try again, or choose another place.', 'bad'); return false; }
}

async function saveBackup() {
  if (await saveAndTell(`hesab-backup-${todayISO()}.json`, toBackup(state.snapshot, lists.exportData()), 'application/json', 'Backup saved')) store.set('hesab.lastBackup', todayISO());
}

function moveSheet() {
  openSheet(moving.guideHTML(mode(), { phone: install.isMobile, pending: isQueued() ? pendingCount() : 0 }), {
    onMount: (wrap) => $('#moveBackup', wrap)?.addEventListener('click', saveBackup),
  });
}

function installSheet() {
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>Add to Home Screen</b><button class="txt-btn" data-close>Done</button></div>
    <div class="install-hero"><img src="icon.svg" alt="" width="72" height="72"><p>Hesab works like a regular app: full-screen, offline, and one tap away.</p></div>
    ${install.installGuideHTML()}`);
}

function header(title, subtitle, { extra = '' } = {}) {
  const synced = isDemo() ? 'Sample data' : isLocal() ? 'On this device' : state.synced ? `Synced ${timeAgo(state.synced)}` : 'Not synced yet';
  const pend = isQueued() ? pendingCount() : 0;
  const needSignIn = isQueued() && !canSend() && !(isCloud() && !account.isStarted());
  const pill = needSignIn
    ? `<button class="sync-pill warn" data-act="${isCloud() ? 'accountSignIn' : 'gsignin'}">${icon('sync', 14, 2.4)}${pend ? `${pend} not synced · ` : ''}Sign in</button>`
    : pend ? `<span class="sync-pill">${pend} waiting to sync</span>` : '';
  return `<header class="hdr">
    <div class="hdr-row">
      <span class="brand"><img src="hesab-icon.svg" alt="Hesab" width="28" height="28"><span class="eyebrow">${pill || esc(synced)}</span></span>
      <div class="hdr-actions">
        ${extra}
        ${!api() ? '' : `<button class="icon-btn" id="syncBtn" data-act="sync" aria-label="Refresh">${icon('sync', 19)}</button>`}
      </div>
    </div>
    <div class="hdr-title">
      <div class="titles">
        <h1>${esc(title)}</h1>
        ${subtitle ? `<p>${subtitle}</p>` : ''}
      </div>
    </div>
  </header>`;
}

function timeAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return shortDate(iso.slice(0, 10));
}

const catIcon = (name, size = 38) => {
  const st = catStyle(name);
  return `<span class="cat-ic" style="--c:${st.color};width:${size}px;height:${size}px">${icon(st.icon, Math.round(size * 0.5))}</span>`;
};

function txRow(t, { date = false } = {}) {
  const sub = date ? `${esc(t.category)} · ${shortDate(t.date)}` : esc(t.category);
  const by = isShared() && t.by && t.by !== account.userId() ? state.snapshot.share.people.find((p) => p.id === t.by)?.name : '';
  return `<button class="tx" data-act="edit" data-id="${esc(t.id)}">
    ${catIcon(t.category)}
    <span class="tx-main"><span class="tx-t">${esc(isEstimated(t) ? t.category : t.note || t.category)}</span><span class="tx-s">${isEstimated(t) ? `<span class="warnTxt">${icon('alert', 12, 2.4)} Filled in for you · tap to check</span>` : sub}${by ? ` · ${esc(by)}` : ''}${t.row < 0 ? ' · saving…' : ''}</span></span>
    <span class="tx-a ${isIncome(t) ? 'inc' : ''}">${isIncome(t) ? money(t.amount, { sign: true }) : money(t.amount)}</span>
  </button>`;
}

const newestFirst = () => [...state.snapshot.transactions].sort((a, b) =>
  a.date !== b.date ? (a.date < b.date ? 1 : -1) : String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

// ───────────────────────────────────────────── Week

function catLine(l, range = null) {
  const avail = l.available;
  const ratio = avail > 0 ? Math.min(1, l.spent / avail) : l.spent > 0 ? 1 : 0;
  const tone = l.remaining < 0 ? 'var(--bad)' : avail > 0 && l.remaining / avail < 0.2 ? 'var(--warn)' : catStyle(l.category.name).color;
  const tag = range ? 'button' : 'div';
  const attrs = range ? ` data-act="catTx" data-cat="${esc(l.category.name)}" data-from="${range[0]}" data-to="${range[1]}" aria-label="See ${esc(l.category.name)} entries"` : '';
  return `<${tag} class="cl${range ? ' tap' : ''}"${attrs}>
    ${catIcon(l.category.name, 36)}
    <div class="cl-main">
      <div class="cl-top"><span class="cl-n">${esc(l.category.name)}</span>
        <span class="cl-r ${l.remaining < 0 ? 'neg' : ''}">${l.remaining < 0 ? money(-l.remaining, { cents: false }) + ' over' : money(l.remaining, { cents: false }) + ' left'}</span></div>
      <div class="bar"><i style="width:${(ratio * 100).toFixed(1)}%;background:${tone}"></i></div>
      <div class="cl-sub">${money(l.spent, { cents: false })} of ${money(l.target, { cents: false })}${l.carried < -0.5 ? ` <em>· ${money(l.carried, { cents: false })} carried</em>` : ''}</div>
    </div>
  </${tag}>`;
}

function estimatedBanner(ym) {
  const est = state.snapshot.transactions.filter((entry) => isEstimated(entry) && entry.date.slice(0, 7) === ym);
  if (!est.length) return '';
  const names = [...new Set(est.map((t) => t.category))];
  return `<button class="card demo est-banner" data-act="reviewEst" data-ym="${ym}">
    <span class="demo-ic">${icon('alert', 20)}</span>
    <span><b>${est.length} ${est.length === 1 ? 'entry was' : 'entries were'} filled in for you</b><small>${esc(names.slice(0, 3).join(', '))}${names.length > 3 ? '…' : ''} weren't recorded last month. Tap to check.</small></span>
    ${icon('right', 16)}
  </button>`;
}

const demoBanner = () => `<button class="card demo" data-act="welcome">
  <span class="demo-ic">${icon('sparkle', 20)}</span>
  <span><b>You're looking at sample data</b><small>Tap to start your own budget</small></span>
  ${icon('right', 16)}
</button>`;

// ───────────────────────────────────────────── Activity

function activityData() {
  const q = state.search.trim().toLowerCase();
  const items = newestFirst().filter((t) => {
    if (state.filter !== 'all' && kindOf(t) !== state.filter) return false;
    if (!q) return true;
    return t.category.toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q) || String(t.amount).includes(q);
  });
  const groups = [];
  for (const t of items.slice(0, 400)) {
    const g = groups[groups.length - 1];
    if (g && g.date === t.date) g.items.push(t); else groups.push({ date: t.date, items: [t] });
  }
  return { items, groups };
}

const countLabel = (n) => `${n} transaction${n === 1 ? '' : 's'}`;

function activityView() {
  const { items, groups } = activityData();
  const chips = [['all', 'All'], ['variable', 'Spending'], ['fixed', 'Bills'], ...(categories().some(isInvest) ? [['invest', 'Invest']] : []), ['income', 'Income']];
  return `
  ${header('Activity', `<span id="actCount">${countLabel(items.length)}</span>`)}
  <div class="search">${icon('search', 18)}<input id="search" type="search" placeholder="Search notes, categories, amounts" value="${esc(state.search)}" autocomplete="off"></div>
  <div class="chips">${chips.map(([k, l]) => `<button class="chip ${state.filter === k ? 'on' : ''}" data-act="filter" data-f="${k}">${l}</button>`).join('')}</div>
  <div id="groups">${groupsHTML(groups)}</div>`;
}

function groupsHTML(groups) {
  if (!groups.length) return `<p class="empty big-empty">No transactions match.</p>`;
  return groups.map((g) => {
    const spent = g.items.filter((t) => !isIncome(t)).reduce((s, t) => s + t.amount, 0);
    return `<section class="group">
      <div class="group-h"><span>${dayTitle(g.date)}</span><span>${spent ? money(spent) : ''}</span></div>
      <div class="card list tight">${g.items.map((t) => txRow(t)).join('')}</div>
    </section>`;
  }).join('');
}

// ───────────────────────────────────────────── Insights

function insightsView() {
  const period = ['week', 'month'].includes(state.insights) ? state.insights : '';
  const views = { trends: insightsTrends, month: insightsMonth, year: insightsYear, week: insightsWeek };
  const body = (views[state.insights] || insightsMonth)();
  const carry = period === 'month' ? state.monthCarry : state.insightCarry;
  return `
  ${header('Insights', `${state.engine.year}`, { extra: period ? `<button class="carry-switch" data-act="carry" data-period="${period}" role="switch" aria-checked="${carry}"><span>Carry over</span><i aria-hidden="true"></i></button>` : '' })}
  <div class="seg insight-period" aria-label="Insights period">
    ${[['week', 'Week'], ['month', 'Month']].map(([k, l]) => `<button class="${period === k ? 'on' : ''}" data-act="insights" data-m="${k}" aria-pressed="${period === k}">${l}</button>`).join('')}
  </div>
  ${body}
  ${period === 'month' ? estimatedBanner(state.engine.month(state.month || state.engine.currentMonth).ym) : ''}
  ${isDemo() ? demoBanner() : ''}
  </div>`;
}

function insightsWeek() {
  const e = state.engine, w = state.week;
  const days = e.daysOf(w);
  const today = todayISO();
  const dayIndexes = new Map(days.map((day, index) => [day, index]));
  const baseLines = e.lines(w);
  const budgets = new Map(baseLines.map((line) => [line.category.name, new Array(days.length).fill(0)]));
  const transactions = newestFirst().filter((entry) => dayIndexes.has(entry.date) && entry.date <= today);
  const daily = new Array(days.length).fill(0);
  for (const entry of transactions) {
    const categoryDays = budgets.get(entry.category);
    if (!categoryDays || !isVariable(entry)) continue;
    const index = dayIndexes.get(entry.date);
    categoryDays[index] += entry.amount;
    daily[index] += entry.amount;
  }
  const lines = baseLines.map((line) => {
    const carried = state.insightCarry ? line.carried : 0;
    const available = line.target + carried;
    const spent = budgets.get(line.category.name).reduce((total, amount) => total + amount, 0);
    return { ...line, spent, carried, available, remaining: available - spent };
  });
  const sum = lines.reduce((total, line) => {
    total.spent += line.spent;
    total.available += line.available;
    total.remaining += line.remaining;
    return total;
  }, { spent: 0, available: 0, remaining: 0 });
  let cumulative = 0;
  const pace = days.map((day, i) => {
    cumulative += daily[i];
    return { day, cumulative, ideal: (Math.max(0, sum.available) * (i + 1)) / days.length, future: day > today };
  });
  const available = Math.max(0, sum.available);
  const progress = available ? sum.spent / available : 0;
  const left = sum.remaining;
  const isCurrent = days.includes(today);
  const elapsed = days.filter((day) => day <= today).length;
  const daysLeft = elapsed ? days.length - elapsed : 0;
  const forecast = daysLeft ? sum.spent * days.length / elapsed : null;
  const recent = transactions.slice(0, 5);
  const over = lines.filter((line) => line.remaining < -0.005).sort((a, b) => a.remaining - b.remaining);
  const markers = paceOverMarkers(over, budgets, days);
  const status = periodStatus(left, elapsed, daysLeft, forecast, sum.available);
  const carried = -lines.reduce((n, l) => n + Math.min(0, l.carried), 0);
  return `
  <div class="stepper">
    <button class="chev" data-act="prevWeek" ${w <= 1 ? 'disabled' : ''} aria-label="Previous week">${icon('left', 20, 2.4)}</button>
    <div><b>${isCurrent ? 'This Week' : `Week ${w}`}</b><span>${weekRange(days)} · Mon–Sun</span></div>
    <button class="chev" data-act="nextWeek" ${w >= e.weeks ? 'disabled' : ''} aria-label="Next week">${icon('right', 20, 2.4)}</button>
  </div>
  <section class="card period-overview week-insights-overview period-${status.tone}">
    <div class="period-summary">
      <div class="period-ring">${chart.ring(progress, 92, 10)}<div class="period-ring-label"><b>${available > 0 ? Math.round(progress * 100) + '%' : '–'}</b><span>${available > 0 ? 'used' : 'no target'}</span></div></div>
      <div class="period-copy">
        ${statusPill(status)}
        <span class="lbl">${left < 0 ? 'Over by' : 'Left to spend'}</span>
        <div class="period-value"><strong class="period-amount">${usd(Math.abs(left))}</strong>${daysLeft ? `<span class="sub">${daysLeft} day${daysLeft === 1 ? '' : 's'} left</span>` : ''}</div>
        <span class="sub">${money(sum.spent, { cents: false })} spent of ${money(available, { cents: false })}</span>
        ${carried > 0.005 ? `<span class="sub carry-note">${usd(-carried)} carried from last week</span>` : ''}
      </div>
    </div>
    <div class="period-chart">
      ${paceHeading(daysLeft > 0, markers.length > 0)}
      ${chart.paceChart(pace, { forecast, markers, entryRange: [days[0], days.at(-1)] })}
      ${paceSelectionPanel(days[0], days.at(-1))}
    </div>
  </section>
  <section class="card period-categories">
    <div class="card-h"><h2>By category</h2></div>
    ${chart.weekCategories(lines, { from: days[0], to: days.at(-1) })}
    <div class="category-legend" aria-label="Category chart legend">
      <span><i class="category-legend-within"></i>Within</span>
      <span><i class="category-legend-over"></i>Over</span>
      <span><i class="category-legend-target"></i>Target</span>
      ${carried > 0.005 ? '<span><i class="category-legend-adjusted"></i>Adj.</span>' : ''}
    </div>
  </section>
  ${guideCard(weekGuide(lines, over, { elapsed, daysLeft, forecast, ...sum }))}
  <section class="card list">
    <div class="card-h"><h2>Over / under target</h2><span class="muted">${over.length ? `${over.length} over` : 'All on track'}</span></div>
    ${lines.map((l) => catLine(l, [days[0], days.at(-1)])).join('')}
  </section>
  <section class="card list">
    <div class="card-h"><h2>Weekly activity</h2><button class="link" data-act="tab" data-tab="activity">See all</button></div>
    ${recent.length ? recent.map((transaction) => txRow(transaction, { date: true })).join('') : '<p class="empty">No entries this week.</p>'}
  </section>`;
}

function insightsTrends() {
  const e = state.engine;
  const cur = e.currentWeek;
  const bars = e.weekBars(cur, 16);
  const done = bars.filter((b) => b.week < cur && b.active);
  const avg = done.length ? done.reduce((s, b) => s + b.spent, 0) / done.length : 0;
  const under = done.filter((b) => b.spent <= b.target).length;
  const sel = bars.find((b) => b.week === state.week) || bars[bars.length - 1];
  const savings = e.savings(state.week).filter((s) => s.amount > 0).sort((a, b) => b.amount - a.amount);
  const totalSavings = savings.reduce((s, x) => s + x.amount, 0);
  const tracked = e.trackedWeeks(state.week);
  return `
  <section class="card">
    <div class="card-h"><h2>Weekly spending</h2><span class="muted">Week ${sel.week} · ${money(sel.spent, { cents: false })}</span></div>
    <div id="weekBars">${chart.weekBars(bars, sel.week)}</div>
    <div class="tiles">
      <div class="tile"><span>Average week</span><b>${money(avg, { cents: false })}</b></div>
      <div class="tile"><span>Weekly budget</span><b>${money(e.weeklyTargetTotal, { cents: false })}</b></div>
      <div class="tile"><span>Under budget</span><b>${under}/${done.length} wks</b></div>
    </div>
  </section>

  <section class="card">
    <div class="card-h"><h2>Daily rhythm</h2><span class="muted" id="hmInfo">Tap a day</span></div>
    <div class="hm-wrap">${chart.heatmap(e.dailyVariable())}</div>
    <div class="hm-legend"><span>Less</span>${[0, 1, 2, 3, 4, 5].map((l) => `<i class="hm l${l}"></i>`).join('')}<span>More</span></div>
  </section>

  <section class="card">
    <div class="card-h"><h2>Under budget so far</h2><span class="muted">${tracked} tracked week${tracked === 1 ? '' : 's'}</span></div>
    <p class="kpi good">${money(totalSavings, { cents: false })}</p>
    ${savedPeriod(state.week)}
    <p class="hint">Weekly budget you didn't use, per category, counted only for weeks with entries (overspending carries into the next week instead). This is not money saved: see Month → Left to save or invest for that.</p>
    ${savings.length ? chart.hbars(savings.map((s) => ({ category: s.category.name, amount: s.amount }))) : ''}
  </section>`;
}

/** Which dates "Under budget so far" covers: from the first week with an entry to the end of the selected week. */
function savedPeriod(throughWeek) {
  const e = state.engine;
  const first = e.active.findIndex(Boolean) + 1;
  if (!first || first > throughWeek) return '';
  const end = e.daysOf(throughWeek).at(-1);
  const span = throughWeek - first + 1, tracked = e.trackedWeeks(throughWeek), skipped = span - tracked;
  return `<p class="saved-period">${icon('calendar', 15)}<span><b>${shortDate(e.firstDay(first))} – ${shortDate(end)}, ${e.year}</b> · weeks ${first}–${throughWeek}${skipped > 0 ? `<br>${skipped} week${skipped === 1 ? '' : 's'} with no entries left out` : ''}</span></p>`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m) => MONTHS[m - 1];
const usd = (v) => money(v, { cents: false });

function insightsMonth() {
  const e = state.engine;
  const m = state.month || e.currentMonth;
  const today = todayISO();
  const mo = e.month(m, e.year, today);
  const previous = state.monthCarry ? (m === 1 ? e.month(12, e.year - 1) : e.month(m - 1)) : null;
  const priorDeficits = new Map(previous?.lines.map((line) => [line.category.name, Math.min(0, line.target - line.spent)]));
  const lines = mo.lines.map((line) => {
    const carried = priorDeficits.get(line.category.name) ?? 0;
    const available = line.target + carried;
    return { ...line, carried, available, remaining: available - line.spent };
  });
  const carried = -lines.reduce((sum, line) => sum + line.carried, 0);
  const target = mo.variableTarget - carried;
  const available = Math.max(0, target);
  const items = mo.lines.map((l) => ({ category: l.category.name, amount: l.spent })).filter((i) => i.amount > 0).sort((a, c) => c.amount - a.amount);
  const elapsed = today < mo.first ? 0 : today > mo.last ? mo.days : Number(today.slice(8, 10));
  const progress = available > 0 ? mo.variableSpent / available : 0;
  const monthLeft = target - mo.variableSpent;
  const daysLeft = elapsed > 0 ? mo.days - elapsed : 0;
  const forecast = elapsed > 0 ? mo.variableSpent * mo.days / elapsed : null;
  const status = periodStatus(monthLeft, elapsed, daysLeft, forecast, target);
  const over = lines.filter((line) => line.remaining < -0.005).sort((a, b) => a.remaining - b.remaining);
  const monthDays = mo.daily.map((_, i) => addDays(mo.first, i));
  const markers = paceOverMarkers(over, mo.dailyByCategory, monthDays);
  let cumulative = 0;
  const pace = mo.daily.map((amount, i) => {
    const day = addDays(mo.first, i);
    cumulative += amount;
    return { day, cumulative, ideal: available * (i + 1) / mo.days, future: day > today };
  });
  return `
  <div class="stepper">
    <button class="chev" data-act="prevMonth" ${m <= 1 ? 'disabled' : ''} aria-label="Previous month">${icon('left', 20, 2.4)}</button>
    <div><b>${monthName(m)} ${e.year}</b><span>${shortDate(mo.first)} – ${shortDate(mo.last)} · ${mo.days} days</span></div>
    <button class="chev" data-act="nextMonth" ${m >= 12 ? 'disabled' : ''} aria-label="Next month">${icon('right', 20, 2.4)}</button>
  </div>
  <section class="card period-overview month-overview month-${status.tone}">
    <div class="card-h"><h2>${monthName(m)} pace</h2></div>
    <div class="period-summary">
      <div class="period-ring">${chart.ring(progress, 92, 10, 'var(--good)')}<div class="period-ring-label"><b>${available > 0 ? Math.round(progress * 100) + '%' : '–'}</b><span>${available > 0 ? 'used' : 'no room'}</span></div></div>
      <div class="period-copy">
        <span class="lbl">${monthLeft < 0 ? 'Over by' : 'Left this month'}</span>
        <div class="period-value"><strong class="period-amount">${usd(Math.abs(monthLeft))}</strong>${daysLeft ? `<span class="sub">${daysLeft} day${daysLeft === 1 ? '' : 's'} left</span>` : ''}</div>
        <span class="sub">${usd(mo.variableSpent)} spent of ${usd(available)}</span>
        ${statusPill(status, 'month-status')}
        ${carried > 0.5 ? `<span class="sub carry-note">${usd(carried)} carried from ${monthName(previous.month)}</span>` : ''}
      </div>
    </div>
    <div class="period-chart">
      ${paceHeading(daysLeft > 0, markers.length > 0)}
      ${chart.paceChart(pace, { monthly: true, forecast: daysLeft ? forecast : null, markers, entryRange: [mo.first, mo.last] })}
      ${paceSelectionPanel(mo.first, mo.last)}
    </div>
  </section>
  ${guideCard(monthGuide(mo, lines, { target, elapsed, daysLeft, forecast, today }), elapsed && elapsed < mo.days ? `Day ${elapsed} of ${mo.days}` : '')}
  <section class="card list">
    <div class="card-h"><h2>Over / under target</h2><span class="muted">${over.length ? `${over.length} over` : 'All on track'}</span></div>
    ${lines.map((line) => catLine(line, [mo.first, mo.last])).join('')}
  </section>
  <section class="card">
    <div class="card-h"><h2>Where it went</h2><span class="muted">${usd(mo.variableSpent)} of ${usd(available)}</span></div>
    ${items.length ? `<div class="donut-row">
      ${chart.donut(items, { from: mo.first, to: mo.last })}
      <ul class="legend-list">${items.slice(0, 6).map((i) => `<li><button type="button" data-act="catTx" data-cat="${esc(i.category)}" data-from="${mo.first}" data-to="${mo.last}" aria-label="Show ${esc(i.category)} transactions"><i style="background:${catStyle(i.category).color}"></i><span>${esc(i.category)}</span><b>${Math.round((100 * i.amount) / (mo.variableSpent || 1))}%</b></button></li>`).join('')}</ul>
    </div>` : '<p class="empty">No spending logged this month.</p>'}
  </section>
  ${planCard(mo.ym)}
  ${mo.count ? leftCard(mo, e.monthVsPlan(mo.ym), elapsed, forecast) : ''}`;
}

// ───────────────────────────────────────────── guidance: plain next steps from the numbers

/** A short list of "what to do next" lines. Each tip: { tone: 'bad'|'warn'|'good'|'info', text }. */
function guideCard(tips, note = '') {
  if (!tips.length) return '';
  const ic = { bad: 'alert', warn: 'alert', good: 'check', info: 'sparkle' };
  return `<section class="card guide">
    <div class="card-h"><h2>What to do next</h2>${note ? `<span class="muted">${esc(note)}</span>` : ''}</div>
    <ul>${tips.slice(0, 4).map((t) => `<li class="${t.tone}"><span class="g-ic">${icon(ic[t.tone] || 'sparkle', 15, 2.4)}</span><span>${t.title ? `<strong class="guide-title">${esc(t.title)}</strong>` : ''}${t.text}</span></li>`).join('')}</ul>
  </section>`;
}
const hl = (s) => `<b>${esc(s)}</b>`;

function paceHeading(showForecast, showMarkers = false) {
  return `<div class="card-h"><h2>Pace</h2><span class="legend"><i class="lg-line"></i>Spent <i class="lg-dash"></i>Even pace
    ${showForecast ? '<i class="lg-forecast"></i>Forecast' : ''}
    ${showMarkers ? '<i class="lg-over"></i>Went over' : ''}</span></div>`;
}

function periodStatus(remaining, elapsed, daysLeft, forecast, target) {
  if (!elapsed) return { tone: 'neutral', label: 'Upcoming' };
  if (remaining < -0.005) return { tone: 'bad', label: 'Over budget' };
  if (daysLeft && forecast - target > 0.005) return { tone: 'warn', label: 'Pacing over budget' };
  return { tone: 'good', label: daysLeft ? 'On track' : 'Within budget' };
}

function statusPill(status, extra = '') {
  const glyph = { good: 'check', neutral: 'calendar', warn: 'alert', bad: 'alert' };
  return `<span class="pill ${status.tone} ${extra}">${icon(glyph[status.tone], 12, 2.4)}${status.label}</span>`;
}

function paceOverMarkers(over, dailyByCategory, days) {
  return over.map((line) => {
    let spent = 0;
    const dayIndex = dailyByCategory.get(line.category.name)?.findIndex((amount) => {
      spent += amount;
      return amount > 0 && spent > Math.max(0, line.available) + 0.005;
    }) ?? -1;
    if (dayIndex < 0) return [];
    return (dailyByCategory.get(line.category.name) || []).flatMap((amount, index) =>
      index >= dayIndex && amount > 0 ? [{ dayIndex: index, day: days[index], category: line.category.name, amount, overAmount: Math.max(0, line.spent - line.available) }] : []);
  }).flat().sort((a, b) => a.dayIndex - b.dayIndex);
}

function paceSelectionPanel(from, to) {
  const selection = state.paceSelection;
  if (!selection) return '';
  if (selection.day && (selection.day < from || selection.day > to)) return '';
  const days = selection.days ? new Set(selection.days) : null;
  const items = newestFirst().filter((entry) => entry.category === selection.category &&
    (selection.day ? entry.date === selection.day : days?.has(entry.date)));
  const period = selection.day ? shortDate(selection.day) : `${days?.size || 0} over-spending day${days?.size === 1 ? '' : 's'}`;
  return `<section class="pace-detail" role="dialog" aria-modal="false" aria-label="${esc(selection.category)} purchase details"><div class="pace-detail-head"><b>${esc(selection.category)} · ${period}</b><button type="button" data-act="paceClose" aria-label="Close details">${icon('close', 16, 2.4)}</button></div>
    ${items.length ? items.map((entry) => txRow(entry, { date: !selection.day })).join('') : '<p class="hint">No purchases on the selected over-spending days.</p>'}</section>`;
}

function weekGuide(lines, over, { elapsed, daysLeft, forecast, spent, available, remaining }) {
  if (!elapsed) return [{ tone: 'info', text: 'This week hasn’t started yet.' }];
  const tips = over.slice(0, 2).map((line) => {
    const amount = -line.remaining;
    const baseOver = line.spent - line.target;
    const carry = line.carried < -0.005
      ? `${baseOver > 0.005 ? ` That's ${usd(baseOver)} over before carry over.` : ''} Carry over lowered its spending limit to ${usd(Math.max(0, line.available))}.` : '';
    return {
      tone: amount <= 10 ? 'warn' : 'bad',
      title: `${line.category.name} is ${usd(amount)} over`,
      text: `${usd(line.spent)} spent against a ${usd(line.target)} weekly target.${carry}${daysLeft ? ' Hold off on further spending in this category through Sunday.' : ''}`,
    };
  });
  const headroom = lines.filter((line) => line.available > 0 && line.remaining >= line.available * 0.2)
    .sort((a, b) => b.remaining - a.remaining).slice(0, 3);
  if (remaining >= -0.005 && daysLeft && forecast - available > 0.005) {
    tips.push({ tone: 'warn', title: `Projected to finish ${usd(forecast - available)} over`,
      text: `Keep total spending to about ${usd(Math.max(0, remaining) / daysLeft)} a day for the remaining ${daysLeft} day${daysLeft === 1 ? '' : 's'}.` });
  } else if (headroom.length) {
    const total = headroom.reduce((sum, line) => sum + line.remaining, 0);
    tips.push({ tone: 'good', title: `${usd(total)} left in ${headroom.map((line) => line.category.name).join(', ')}`,
      text: daysLeft ? 'These categories are within their targets for the week.' : 'These categories finished the week under their targets.' });
  }
  if (!tips.length && !spent) return [{ tone: 'info', text: 'No spending recorded for this week.' }];
  return tips;
}

function monthGuide(mo, lines, { target, elapsed, daysLeft, forecast, today }) {
  const e = state.engine, m = mo.month;
  if (mo.first > today) return [{ tone: 'info', text: `${monthName(m)} hasn't started yet. Set monthly amounts for bills and income in Settings so this report can track them.` }];
  if (!mo.count) return [{ tone: 'info', text: `Nothing was logged in ${monthName(m)}.` }];
  const tips = [];
  const planM = e.monthVsPlan(mo.ym);
  if (today <= mo.last && planM.invest.plan > 0 && planM.income.plan > 0) {
    const forSpend = Math.max(mo.income, planM.income.plan) - Math.max(mo.fixed, planM.fixed.plan) - Math.max(mo.invest, planM.invest.plan);
    if (mo.variableTarget > forSpend + 5) {
      const perWeek = (mo.variableTarget - forSpend) / (mo.days / 7);
      tips.push({ tone: 'bad', text: `To invest ${hl(usd(planM.invest.plan))} this month, everyday spending can be about ${usd(Math.max(0, forSpend))}, but your weekly budgets add up to ${usd(mo.variableTarget)}. Lower them by about ${hl(usd(perWeek))} a week in Settings.` });
    }
  }
  const est = state.snapshot.transactions.filter((t) => isEstimated(t) && t.date.slice(0, 7) === mo.ym);
  if (est.length) tips.push({ tone: 'bad', text: `${hl(`${est.length} ${est.length === 1 ? 'entry' : 'entries'}`)} for ${monthName(m)} ${est.length === 1 ? 'was' : 'were'} filled in for you because nothing was recorded (${[...new Set(est.map((t) => esc(t.category)))].join(', ')}). Tap the ⚠ in Bills & income to confirm or fix ${est.length === 1 ? 'it' : 'them'}.` });
  const isCurrent = today <= mo.last;
  if (daysLeft > 0 && (target !== 0 || mo.variableSpent > 0)) {
    const room = target - mo.variableSpent;
    const remaining = `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`;
    if (room < -0.005) tips.push({ tone: 'bad', text: `This month's spending budget is already ${hl(usd(-room))} over with ${remaining}.` });
    else if (forecast - target > 0.005) tips.push({ tone: 'warn', text: `With ${remaining}, spending is projected to reach ${hl(usd(forecast))}, or ${usd(forecast - target)} over budget. Keep to about ${hl(usd(Math.max(0, room) / daysLeft))} a day to stay on budget.` });
    else tips.push({ tone: 'good', text: `With ${remaining}, spending is projected to finish around ${hl(usd(forecast))} on a ${usd(target)} budget.` });
  }
  // the category furthest past its share of the month so far
  const share = elapsed / mo.days;
  const gaps = lines.map((l) => ({ l, paceTarget: Math.max(0, l.available) * share }))
    .map(({ l, paceTarget }) => ({ l, gap: l.spent - paceTarget, paceTarget }))
    .filter((x) => x.gap > Math.max(10, x.paceTarget * 0.15)).sort((a, c) => c.gap - a.gap);
  if (gaps[0]) {
    const { l, gap } = gaps[0];
    tips.push(isCurrent
      ? { tone: 'warn', text: `${hl(l.category.name)} is the biggest gap: ${usd(l.spent)} so far, ${usd(gap)} more than its budget for ${elapsed} days.` }
      : { tone: 'warn', text: `${hl(l.category.name)} went ${usd(gap)} over its monthly budget. If that's normal now, raise its weekly target in Settings; if not, trim it next month.` });
  }
  const plan = e.monthVsPlan(mo.ym);
  const due = plan.rows.filter((r) => r.kind === 'fixed' && r.plan > 0 && r.actual === 0);
  if (isCurrent && due.length) {
    const total = due.reduce((s, r) => s + r.plan, 0);
    const manual = due.filter((r) => !(r.repeat && !r.repeat.varies && canAutoAdd()));
    tips.push({ tone: 'info', text: `Bills still coming this month: ${due.slice(0, 3).map((r) => `${esc(r.category.name)} ${usd(r.plan)}`).join(', ')}${due.length > 3 ? ` and ${due.length - 3} more` : ''} (${hl(usd(total))}). Keep that much aside.${manual.length ? ` Tap ✓ in Bills & income once paid${manual.some((r) => r.repeat?.varies) ? ' and enter the amount' : ''}.` : ''}` });
  } else if (!isCurrent && due.length) {
    tips.push({ tone: 'info', text: `${due.map((r) => esc(r.category.name)).join(', ')} ${due.length === 1 ? 'has' : 'have'} no payment for ${monthName(m)}. If ${due.length === 1 ? 'it was' : 'they were'} paid, tap ✓ in Bills & income below.` });
  }
  if (!isCurrent && target > 0 && mo.variableSpent <= target) {
    tips.push({ tone: 'good', text: `Everyday spending finished ${hl(usd(target - mo.variableSpent))} under the ${usd(target)} budget.` });
  }
  if (!isCurrent) {
    if (mo.income > 0) {
      const rate = mo.net / mo.income;
      tips.push(mo.net < 0
        ? { tone: 'bad', text: `You spent ${hl(usd(-mo.net))} more than came in this month.` }
        : { tone: 'good', text: `You kept ${hl(usd(mo.net))}, ${Math.round(rate * 100)}% of what came in.` });
    }
  }
  if (m > 1) {
    const prev = e.month(m - 1);
    if (prev.variableSpent > 0 && mo.variableSpent > 0 && !isCurrent) {
      const ch = (mo.variableSpent - prev.variableSpent) / prev.variableSpent;
      if (Math.abs(ch) >= 0.1) tips.push({ tone: ch < 0 ? 'good' : 'info', text: `Spending was ${Math.round(Math.abs(ch) * 100)}% ${ch < 0 ? 'lower' : 'higher'} than ${monthName(m - 1)}.` });
    }
  }
  return tips;
}

function yearGuide(months, top) {
  const tips = [];
  const logged = months.filter((m) => m.income || m.variable || m.fixed);
  if (!logged.length) return tips;
  const inc = months.reduce((s, m) => s + m.income, 0), out = months.reduce((s, m) => s + m.variable + m.fixed, 0);
  if (inc > 0) tips.push(inc - out < 0
    ? { tone: 'bad', text: `So far this year you've spent ${hl(usd(out - inc))} more than came in. Start with the biggest category below.` }
    : { tone: 'good', text: `You've kept ${hl(usd(inc - out))} this year, ${Math.round(((inc - out) / inc) * 100)}% of income. Saving 20% or more is a common goal.` });
  const variable = months.reduce((s, m) => s + m.variable, 0);
  if (top[0] && variable > 0 && !isIncome(top[0])) {
    const c = catByName(top[0].category);
    if (c && isVariable(c)) tips.push({ tone: 'info', text: `${hl(top[0].category)} is ${Math.round((100 * top[0].amount) / variable)}% of your everyday spending. Cutting it by 10% saves about ${usd(top[0].amount * 0.1)} a year.` });
  }
  const full = logged.filter((m) => m.variable > 0);
  if (full.length >= 2) {
    const hi = full.reduce((a, c) => (c.variable > a.variable ? c : a));
    tips.push({ tone: 'info', text: `${monthName(hi.month)} had the most everyday spending (${usd(hi.variable)}). Open it in the Month tab to see what drove it.` });
  }
  return tips;
}

// ───────────────────────────────────────────── entry lists (tap a category or a day)

function entriesSheet(title, sub, items) {
  const total = items.reduce((s, t) => s + (isIncome(t) ? t.amount : -t.amount), 0);
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>${esc(title)}</b><button class="txt-btn" data-close>Done</button></div>
    <div class="sheet-scroll">
      <p class="hint center">${esc(sub)} · ${items.length} entr${items.length === 1 ? 'y' : 'ies'}${items.length ? ` · ${money(Math.abs(total))}` : ''}</p>
      ${items.length ? `<div class="card list tight">${items.map((t) => txRow(t, { date: true })).join('')}</div><p class="hint center">Tap an entry to edit or delete it.</p>` : '<p class="empty">No entries.</p>'}
    </div>`, { cls: 'tall' });
}

function categoryEntries(cat, from, to) {
  const items = newestFirst().filter((t) => t.category === cat && t.date >= from && t.date <= to);
  entriesSheet(cat, `${shortDate(from)} – ${shortDate(to)}`, items);
}

function dayEntries(day) {
  const items = newestFirst().filter((t) => t.date === day);
  if (items.length) entriesSheet(dayTitle(day), shortDate(day), items);
}

/** Bills and income for one month against the monthly plan set in Settings. */
function planCard(ym) {
  const e = state.engine;
  const m = e.monthVsPlan(ym);
  const label = new Date(ym + '-15T12:00:00').toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
  const hasPlan = m.rows.some((r) => r.plan > 0);
  if (!m.rows.length || !hasPlan) {
    return `<section class="card"><div class="card-h"><h2>Bills & income</h2><span class="muted">${esc(label)}</span></div>
      <p class="hint">Set a monthly amount for each bill and income in Settings to see what's paid, what's still due and what came in.</p>
      <button class="ghost" data-act="settings">${icon('gear', 18)} Set monthly amounts</button></section>`;
  }
  const today = todayISO(), isFuture = ym > today.slice(0, 7);
  // the next date a repeating item will be recorded by itself, if it is still ahead this month
  const next = (r) => (r.repeat && !r.repeat.varies && canAutoAdd() && r.actual < r.plan ? r.dates.find((d) => d > today) : null);
  const estOf = (r) => state.snapshot.transactions.filter((t) => t.category === r.category.name && t.date.slice(0, 7) === ym && isEstimated(t)).length;
  const status = (r) => {
    if (estOf(r)) return { t: 'Filled in · check', c: 'est', ic: 'alert' };
    if (!r.plan) return { t: 'No plan', c: 'muted', ic: '' };
    const n = next(r);
    if (r.repeat?.varies && r.actual === 0) {
      const dueOn = r.dates[0];
      if (dueOn && dueOn > today && !isFuture) return { t: `Due ${shortDate(dueOn)}`, c: 'muted', ic: '' };
      if (!isFuture) return { t: 'Enter amount', c: 'est', ic: 'alert' };
    }
    if (n && !r.repeat?.varies) return { t: r.actual === 0 ? `Auto on ${shortDate(n)}` : `Next on ${shortDate(n)}`, c: 'muted', ic: 'sync' };
    if (r.kind === 'invest') {
      if (r.actual >= r.plan - 0.5) return { t: r.actual > r.plan + 0.5 ? `Set aside +${money(r.actual - r.plan, { cents: false })}` : 'Set aside', c: 'pos', ic: 'check' };
      return r.actual > 0 ? { t: `${money(r.plan - r.actual, { cents: false })} to go`, c: 'muted', ic: '' } : { t: 'To set aside', c: 'muted', ic: '' };
    }
    if (r.kind === 'income') {
      if (r.actual >= r.plan) return { t: 'Received', c: 'pos', ic: 'check' };
      return r.actual > 0 ? { t: `${money(r.plan - r.actual, { cents: false })} to come`, c: 'muted', ic: '' } : { t: 'Expected', c: 'muted', ic: '' };
    }
    if (r.actual === 0) return { t: 'Due', c: 'muted', ic: '' };
    if (r.actual > r.plan * 1.02) return { t: `${money(r.actual - r.plan, { cents: false })} over`, c: 'neg', ic: 'alert' };
    return { t: 'Paid', c: 'pos', ic: 'check' };
  };
  const row = (r) => {
    const st = status(r);
    const pct = r.plan ? Math.min(100, (100 * r.actual) / r.plan) : 0;
    const col = r.kind === 'income' ? 'var(--income)' : r.kind === 'invest' ? 'var(--success)' : r.actual > r.plan * 1.02 && r.plan ? 'var(--bad)' : 'var(--spend)';
    const [y, mo] = ym.split('-').map(Number);
    const range = [`${ym}-01`, `${ym}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`];
    const done = r.repeat?.varies ? r.actual > 0 : r.repeat?.kind === 'weeks' ? r.actual >= r.plan - 0.5 : r.actual > 0 && (r.kind === 'fixed' || r.actual >= r.plan);
    const canTick = (r.plan > 0 || r.repeat?.varies) && !done && !isFuture;
    const tick = estOf(r)
      ? `<button class="tick est" data-act="catTx" data-cat="${esc(r.category.name)}" data-from="${range[0]}" data-to="${range[1]}" aria-label="Check ${esc(r.category.name)}">${icon('alert', 16, 2.6)}</button>`
      : done
      ? `<span class="tick on" aria-label="Done">${icon('check', 16, 2.8)}</span>`
      : canTick ? `<button class="tick" data-act="markPaid" data-cat="${esc(r.category.name)}" data-ym="${ym}" aria-label="Mark ${esc(r.category.name)} as ${r.kind === 'income' ? 'received' : r.kind === 'invest' ? 'set aside' : 'paid'}">${icon('check', 16, 2.8)}</button>` : '';
    return `<div class="plan-row"><button class="cl tap" data-act="catTx" data-cat="${esc(r.category.name)}" data-from="${range[0]}" data-to="${range[1]}">${catIcon(r.category.name, 36)}<div class="cl-main">
      <div class="cl-top"><span class="cl-n">${esc(r.category.name)}</span><span class="cl-r ${st.c}">${st.ic ? icon(st.ic, 13, 2.6) + ' ' : ''}${esc(st.t)}</span></div>
      <div class="bar"><i style="width:${pct.toFixed(1)}%;background:${col}"></i></div>
      <div class="cl-sub">${money(r.actual, { cents: false })} of ${r.repeat?.varies ? '~' : ''}${money(r.plan, { cents: false })}${r.repeat?.varies ? ' est.' : ''}${r.repeat?.kind === 'weeks' && !r.repeat.varies ? ` · ${r.times} × ${money(r.each, { cents: false })}` : ''}${r.repeat && r.repeat.kind !== 'none' ? ` · ${esc(repeatLabel(r.repeat).replace(/^Every month on/, 'monthly,'))}` : ''}</div></div></button>${tick}</div>`;
  };
  const inc = m.rows.filter((r) => r.kind === 'income'), bills = m.rows.filter((r) => r.kind === 'fixed'), inv = m.rows.filter((r) => r.kind === 'invest');
  return `<section class="card list">
    <div class="card-h"><h2>${inv.length ? 'Income, bills & invest' : 'Bills & income'}</h2><span class="muted">${esc(label)}</span></div>
    <div class="tiles plan-tiles${inv.length ? ' three' : ''}">
      <div class="tile"><span>Income</span><b class="inc">${compact(m.income.actual)}</b><small>of ${compact(m.income.plan)} planned</small></div>
      <div class="tile"><span>Bills paid</span><b>${compact(m.fixed.actual)}</b><small>of ${compact(m.fixed.plan)} planned</small></div>
      ${inv.length ? `<div class="tile"><span>Invested</span><b class="pos">${compact(m.invest.actual)}</b><small>of ${compact(m.invest.plan)} planned</small></div>` : ''}
    </div>
    ${inc.length ? `<h3 class="sub-h">Income</h3>${inc.map(row).join('')}` : ''}
    ${bills.length ? `<h3 class="sub-h">Bills</h3>${bills.map(row).join('')}` : ''}
    ${inv.length ? `<h3 class="sub-h">Invest · set aside first</h3>${inv.map(row).join('')}` : ''}
    ${m.rows.some((r) => r.plan > 0 && r.actual === 0 && !isFuture) ? `<p class="hint">Tap ✓ when a bill is paid, income arrives or money is set aside. To have it recorded by itself, open it in Settings and choose how often it repeats.</p>` : ''}
  </section>`;
}

/** Year: what was left each month (income − bills − spending), the money free to save or invest. */
function keptCard(months) {
  const today = todayISO(), e = state.engine;
  const done = months.filter((m) => (m.income || m.variable || m.fixed) && `${e.year}-${String(m.month).padStart(2, '0')}` < today.slice(0, 7));
  if (!done.length) return '';
  const kept = done.map((m) => ({ m: m.month, v: m.income - m.variable - m.fixed - m.invest, inv: m.invest, cost: m.variable + m.fixed }));
  const max = Math.max(1, ...kept.map((k) => Math.abs(k.v)));
  const avg = kept.reduce((s, k) => s + k.v, 0) / kept.length;
  const avgCost = kept.reduce((s, k) => s + k.cost, 0) / kept.length;
  return `<section class="card">
    <div class="card-h"><h2>Left each month</h2><span class="muted">avg ${usd(avg)}</span></div>
    <div class="kept">${kept.map((k) => `<div class="kept-r"><span>${monthName(k.m).slice(0, 3)}</span>
      <span class="kept-t"><i class="${k.v < 0 ? 'neg' : ''}" style="width:${((100 * Math.abs(k.v)) / max).toFixed(1)}%"></i></span>
      <b class="${k.v < 0 ? 'neg' : 'pos'}">${usd(k.v)}${k.inv ? `<small>+${usd(k.inv)} invested</small>` : ''}</b></div>`).join('')}</div>
    <p class="hint">Income minus bills, spending and what you invested, for months that are over. A common approach: first keep about 3 months of costs (≈ ${usd(avgCost * 3)} for you) as an emergency fund, then move what's left each month to savings or investments. This is general information, not financial advice.</p>
  </section>`;
}

/** Month: income, then bills and money set aside to invest come off first ("pay yourself first"),
 *  what remains is for everyday spending, and what's left after spending is shown last. */
function leftCard(mo, plan, elapsed, forecast) {
  const today = todayISO();
  const isCurrent = elapsed > 0 && elapsed < mo.days;
  const projSpend = forecast ?? mo.variableSpent;
  const hasInvest = plan.invest.plan > 0 || mo.invest > 0 || categories().some(isInvest);
  const now = { income: mo.income, bills: mo.fixed, invest: mo.invest, spend: mo.variableSpent };
  const end = isCurrent
    ? { income: Math.max(mo.income, plan.income.plan), bills: Math.max(mo.fixed, plan.fixed.plan), invest: Math.max(mo.invest, plan.invest.plan), spend: projSpend }
    : now;
  const forSpend = (x) => x.income - x.bills - x.invest;
  const left = (x) => forSpend(x) - x.spend;
  const v = (n, cls = '') => `<b class="${cls}${n < 0 && cls.startsWith('subv') ? ' neg' : ''}">${n > 0 && cls === 'inc' ? '+' : ''}${usd(n)}</b>`;
  const line = (label, a, b, cls = '', extra = '') => `<span class="${extra}">${label}</span>${v(a, cls)}${isCurrent ? v(b, cls + ' soft') : ''}`;

  // Spent less than the weekly budgets? Offer to invest part of it, once the month is (nearly) over.
  const prev = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 15);
  const prevYm = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  const offerable = mo.ym === prevYm || (isCurrent && mo.days - elapsed <= 2) || (mo.ym === today.slice(0, 7) && !isCurrent);
  const under = mo.variableTarget - mo.variableSpent;
  const extraDone = Math.max(0, mo.invest - plan.invest.plan);
  const extra = Math.floor(Math.min(left(now), under - extraDone) / 10) * 10;
  const offer = offerable && hasInvest && extra >= 20 && !isViewOnly()
    ? `<div class="invest-offer"><span>${icon('sparkle', 18)}</span><p>You spent ${hl(usd(under))} less than your weekly budgets in ${monthName(mo.month)}. Invest some of it?</p>
       <button class="primary small" data-act="investExtra" data-amt="${extra}" data-ym="${mo.ym}">Invest ${usd(extra)}</button></div>`
    : '';

  return `<section class="card left-card">
    <div class="card-h"><h2>${hasInvest ? (isCurrent || mo.ym === todayISO().slice(0, 7) ? 'Your money this month' : 'Your money') : 'Left to save or invest'}</h2><span class="muted">${isCurrent ? 'This month' : monthName(mo.month)}</span></div>
    <div class="left-grid ${isCurrent ? 'two' : ''}">
      <span></span>${isCurrent ? '<small>So far</small><small>By month end</small>' : '<small></small>'}
      ${line('Income', now.income, end.income, 'inc')}
      ${line('Bills', -now.bills, -end.bills)}
      ${hasInvest ? line(`Invest <em>set aside first</em>`, -now.invest, -end.invest, 'invest') : ''}
      ${hasInvest ? `<span class="sub">For spending</span>${v(forSpend(now), 'subv')}${isCurrent ? v(forSpend(end), 'subv soft') : ''}` : ''}
      ${line('Spending', -now.spend, -end.spend)}
      <span class="tot">Left</span><b class="${left(now) < 0 ? 'neg' : ''}">${usd(left(now))}</b>${isCurrent ? `<b class="${left(end) < 0 ? 'neg' : ''}">${usd(left(end))}</b>` : ''}
    </div>
    ${offer}
    <p class="hint">${isCurrent
      ? hasInvest
        ? `After bills and ${hl(usd(end.invest))} set aside to invest, ${hl(usd(forSpend(end)))} is for spending this month. ${left(end) >= 0 ? `At this pace about ${hl(usd(left(end)))} will still be left on ${shortDate(mo.last)}.` : `At this pace spending would go ${hl(usd(-left(end)))} past that by ${shortDate(mo.last)}.`}`
        : `If income and bills come in as planned and spending keeps this pace, about ${hl(usd(Math.max(0, left(end))))} will be left on ${shortDate(mo.last)}. Add an Invest category in Settings to set money aside at the start of each month.`
      : hasInvest
        ? `${hl(usd(mo.invest))} went to investing in ${monthName(mo.month)}${left(now) > 0 ? `, and ${hl(usd(left(now)))} more was left over` : left(now) < 0 ? `, but spending went ${hl(usd(-left(now)))} past what was left for it` : ''}.`
        : left(now) > 0 ? `${hl(usd(left(now)))} was left in ${monthName(mo.month)}: money you can move to savings or investments.` : `Nothing was left in ${monthName(mo.month)}: bills and spending were ${hl(usd(-left(now)))} more than income.`}</p>
  </section>`;
}

function insightsYear() {
  const e = state.engine;
  const months = e.monthly();
  const inc = months.reduce((s, m) => s + m.income, 0);
  const invested = months.reduce((s, m) => s + m.invest, 0);
  const out = months.reduce((s, m) => s + m.variable + m.fixed + m.invest, 0);
  const rate = inc > 0 ? (inc - out) / inc : 0;
  const top = e.totalsBy((t) => !isIncome(t) && Number(t.date.slice(0, 4)) === e.year).slice(0, 6);
  const topMax = top[0]?.amount || 1;
  return `
  <div class="tiles four">
    <div class="tile"><span>Income</span><b class="inc">${compact(inc)}</b></div>
    <div class="tile"><span>Spent</span><b>${compact(months.reduce((s, m) => s + m.variable + m.fixed, 0))}</b><small>spending + bills</small></div>
    <div class="tile"><span>Invested</span><b class="pos">${compact(invested)}</b></div>
    <div class="tile"><span>Kept</span><b class="${inc - out < 0 ? 'neg' : 'pos'}">${compact(inc - out)}</b>${inc > 0 ? `<small>${Math.round(rate * 100)}% of income</small>` : ''}</div>
  </div>
  ${guideCard(yearGuide(months, top))}
  ${keptCard(months)}
  <section class="card">
    <div class="card-h"><h2>Cash flow</h2><span class="legend"><i style="background:var(--income)"></i>In <i style="background:var(--spend)"></i>Spending <i style="background:var(--fixed)"></i>Bills</span></div>
    ${chart.monthBars(months)}
  </section>
  <section class="card list">
    <div class="card-h"><h2>Biggest categories</h2><span class="muted">${e.year}</span></div>
    ${top.map((t) => `<div class="cl">${catIcon(t.category, 36)}<div class="cl-main">
      <div class="cl-top"><span class="cl-n">${esc(t.category)}</span><span class="cl-r">${money(t.amount, { cents: false })}</span></div>
      <div class="bar"><i style="width:${((100 * t.amount) / topMax).toFixed(1)}%;background:${catStyle(t.category).color}"></i></div></div></div>`).join('')}
  </section>`;
}

// ───────────────────────────────────────────── bottom sheets

function openSheet(html, { onMount, cls = '' } = {}) {
  closeSheet(true);
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="backdrop" data-close></div><div class="sheet ${cls}" role="dialog" aria-modal="true"><div class="grab" data-grab></div>${html}</div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('locked');
  requestAnimationFrame(() => wrap.classList.add('open'));
  wrap.addEventListener('click', (ev) => { if (ev.target.closest('[data-close]')) closeSheet(); });
  enableDragToClose(wrap);
  onMount?.(wrap);
  return wrap;
}

function closeSheet(immediate = false) {
  const wrap = $('.sheet-wrap');
  if (!wrap) return;
  document.body.classList.remove('locked');
  if (immediate) { wrap.remove(); return; }
  wrap.classList.remove('open');
  setTimeout(() => wrap.remove(), 320);
}

function enableDragToClose(wrap) {
  const sheet = $('.sheet', wrap), grab = $('[data-grab]', wrap);
  let y0 = null, dy = 0;
  grab.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; sheet.style.transition = 'none'; }, { passive: true });
  grab.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = `translateY(${dy}px)`; }, { passive: true });
  grab.addEventListener('touchend', () => {
    sheet.style.transition = ''; sheet.style.transform = '';
    if (dy > 110) closeSheet();
    y0 = null; dy = 0;
  });
}

// ---- add / edit entry ----

/** Add or edit an entry. `preset` pre-fills a new one (e.g. a bill whose amount changes each month). */
function entrySheet(tx = null, preset = null) {
  if (!tx && viewOnlyStop()) return;
  const cats = categories();
  const pc = preset?.category ? catByName(preset.category) : null;
  const draft = {
    amount: tx ? String(tx.amount) : preset?.amount ? String(preset.amount) : '',
    category: tx?.category || pc?.name || '',
    date: tx?.date || preset?.date || todayISO(),
    note: isEstimated(tx) ? '' : tx?.note || preset?.note || '',
    kind: tx ? kindOf(tx) : pc ? kindOf(pc) : 'variable',
  };
  const kinds = [['variable', 'Spending'], ['fixed', 'Bills'], ...(cats.some(isInvest) ? [['invest', 'Invest']] : []), ['income', 'Income']];

  const html = `
    <div class="sheet-h">
      <button class="txt-btn" data-close>Cancel</button>
      <b>${tx ? 'Edit' : 'New entry'}</b>
      ${tx ? `<button class="txt-btn bad" data-act="delete">Delete</button>` : '<span style="width:56px"></span>'}
    </div>
    ${isEstimated(tx) ? `<p class="est-note">${icon('alert', 15, 2.4)}<span>Hesab filled this in because it wasn't recorded last month. Check the amount and date, then tap <b>Confirm</b>. If it wasn't paid, delete it.</span></p>` : ''}
    <div class="amount" id="amt"><span class="cur">$</span><span id="amtV"></span><span class="caret"></span></div>
    <div class="seg small" id="kinds">${kinds.map(([k, l]) => `<button data-k="${k}">${l}</button>`).join('')}</div>
    <div class="cats" id="cats"></div>
    <div class="meta-row">
      <label class="meta">${icon('calendar', 17)}<span id="dateLbl"></span><input type="date" id="date" value="${draft.date}"></label>
      <label class="meta grow">${icon('note', 17)}<input id="note" placeholder="Add a note" value="${esc(draft.note)}" maxlength="120" enterkeyhint="done"></label>
    </div>
    <div class="keypad" id="keypad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'].map((k) =>
      `<button data-key="${k}" aria-label="${k === 'del' ? 'Delete digit' : k}">${k === 'del' ? icon('del', 24) : k}</button>`).join('')}</div>
    <button class="primary" id="save" disabled>${isEstimated(tx) ? 'Confirm' : tx ? 'Save changes' : 'Add'}</button>`;

  openSheet(html, {
    cls: 'entry',
    onMount(wrap) {
      const amtV = $('#amtV', wrap), save = $('#save', wrap), catsEl = $('#cats', wrap);

      const paint = () => {
        const n = draft.amount;
        amtV.textContent = n === '' ? '0' : Number(n.split('.')[0]).toLocaleString('en-CA') + (n.includes('.') ? '.' + n.split('.')[1] : '');
        $('#amt', wrap).classList.toggle('zero', n === '' || Number(n) === 0);
        wrap.querySelectorAll('#kinds button').forEach((b) => b.classList.toggle('on', b.dataset.k === draft.kind));
        const list = cats.filter((c) => kindOf(c) === draft.kind);
        catsEl.innerHTML = list.map((c) => `<button class="cat ${draft.category === c.name ? 'on' : ''}" data-cat="${esc(c.name)}" style="--c:${catStyle(c.name).color}">
          ${catIcon(c.name, 40)}<span>${esc(c.name)}</span></button>`).join('');
        $('#dateLbl', wrap).textContent = draft.date === todayISO() ? 'Today' : shortDate(draft.date);
        save.disabled = !(Number(draft.amount) > 0 && draft.category);
      };

      $('#keypad', wrap).addEventListener('click', (e) => {
        const b = e.target.closest('[data-key]'); if (!b) return;
        const k = b.dataset.key; let n = draft.amount;
        if (k === 'del') n = n.slice(0, -1);
        else if (k === '.') { if (!n.includes('.')) n = (n || '0') + '.'; }
        else {
          const [, dec] = n.split('.');
          if (dec != null && dec.length >= 2) return;
          if (n.replace('.', '').length >= 8) return;
          n = n === '0' ? k : n + k;
        }
        draft.amount = n; paint();
      });
      $('#kinds', wrap).addEventListener('click', (e) => {
        const b = e.target.closest('[data-k]'); if (!b) return;
        draft.kind = b.dataset.k;
        if (!cats.some((c) => c.name === draft.category && kindOf(c) === draft.kind)) draft.category = '';
        paint();
      });
      catsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-cat]'); if (!b) return;
        draft.category = b.dataset.cat; paint();
      });
      $('#date', wrap).addEventListener('change', (e) => { if (e.target.value) draft.date = e.target.value; paint(); });
      $('#note', wrap).addEventListener('input', (e) => { draft.note = e.target.value; });
      $('#note', wrap).addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

      save.addEventListener('click', async () => {
        if (tx && stillSending(tx)) return;
        const entry = { amount: Math.round(Number(draft.amount) * 100) / 100, category: draft.category, date: draft.date, note: draft.note.trim() };
        closeSheet();
        if (tx) await updateEntry(tx, entry); else await addEntry(entry);
      });
      wrap.querySelector('[data-act="delete"]')?.addEventListener('click', () => {
        if (stillSending(tx)) return;
        if (confirm(`Delete this ${tx.category} entry of ${money(tx.amount)}? It will be removed from your sheet.`)) {
          closeSheet(); deleteEntry(tx);
        }
      });
      paint();
    },
  });
}

function reorderCategories(names) {
  const s = state.snapshot;
  names.forEach((n, i) => { const c = s.categories.find((x) => x.name === n); if (c) c.order = i + 1; });
  setSnapshot(s, { keepWeek: true });
  render();
  syncCategories();
}

/** Drag rows by their grip to reorder (touch and mouse). Calls onDone with the new order. */
function enableReorder(list, onDone) {
  let row = null, startY = 0, moved = false;
  const rows = () => [...list.querySelectorAll('.row[data-name]')];
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('[data-grip]'); if (!grip) return;
    row = grip.closest('.row'); startY = e.clientY; moved = false;
    row.classList.add('dragging'); grip.setPointerCapture(e.pointerId); e.preventDefault();
  });
  list.addEventListener('pointermove', (e) => {
    if (!row) return;
    const dy = e.clientY - startY;
    row.style.transform = `translateY(${dy}px)`;
    const all = rows(), i = all.indexOf(row);
    const prev = all[i - 1], next = all[i + 1];
    if (next && e.clientY > next.getBoundingClientRect().top + next.offsetHeight / 2) {
      next.after(row); startY += next.offsetHeight; row.style.transform = `translateY(${e.clientY - startY}px)`; moved = true;
    } else if (prev && e.clientY < prev.getBoundingClientRect().top + prev.offsetHeight / 2) {
      prev.before(row); startY -= prev.offsetHeight; row.style.transform = `translateY(${e.clientY - startY}px)`; moved = true;
    }
  });
  const end = () => {
    if (!row) return;
    row.classList.remove('dragging'); row.style.transform = '';
    row = null;
    if (moved) onDone(rows().map((r) => r.dataset.name));
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}

// ---- settings ----

const KIND_LABEL = { variable: 'Spending', fixed: 'Bill', invest: 'Invest', income: 'Income' };
const KIND_GROUP = { variable: 'Weekly spending', fixed: 'Bill', invest: 'Invest', income: 'Income' };

function settingsSheet({ showConnect = false, asPage = state.tab === 'settings', page = state.settingsPage } = {}) {
  const e = state.engine, m = mode();
  const editable = canEditCategories(), local = isLocal();
  const cats = categories();
  const gSheet = g.chosenSheet();
  const sourceRow = (key, title, sub, ic) => `<button class="src ${m === key ? 'on' : ''}" data-src="${key}">
      <span class="src-ic">${icon(ic, 20)}</span><span class="src-t"><b>${title}</b><small>${sub}</small></span>
      ${m === key ? `<span class="src-ck">${icon('check', 18, 2.6)}</span>` : ''}</button>`;

  const catRow = (c) => {
    const k = kindOf(c);
    const cell = k === 'variable'
      ? `<span class="plan-in"><span class="money-in">$<input type="number" inputmode="decimal" min="0" step="1" data-target="${esc(c.name)}" value="${e.targets[c.name] || 0}" aria-label="${esc(c.name)} weekly budget"></span><small>/wk</small></span>`
      : canEditPlans()
        ? `<span class="plan-in"><span class="money-in">$<input type="number" inputmode="decimal" min="0" step="1" data-plan="${esc(c.name)}" data-kind="${k}" data-mult="${perMonth(c.name)}" value="${e.plans[c.name] || 0}" aria-label="${esc(c.name)} amount"></span><small>${unitOf(c.name)}</small></span>`
        : '';
    return `<div class="row" data-name="${esc(c.name)}">${editable ? `<span class="grip" data-grip aria-label="Drag to reorder">${icon('grip', 18)}</span>` : ''}${catIcon(c.name, 30)}
      ${editable ? `<button class="row-name" data-cat-edit="${esc(c.name)}">${esc(c.name)}</button>` : `<span>${esc(c.name)}</span>`}
      ${cell}</div>`;
  };
  const planTotal = (k) => cats.filter((c) => kindOf(c) === k).reduce((sum, c) => sum + (e.plans[c.name] || 0) * perMonth(c.name), 0);
  const GROUPS = [
    { k: 'variable', title: 'Weekly spending', sub: 'Shown in the weekly report. Each one has a weekly budget; what you don\'t spend is saved, overspending carries into next week.', add: 'New spending category',
      total: `<div class="row total"><span>Weekly budget</span><b id="tTotal">${money(e.weeklyTargetTotal, { cents: false })}</b></div>` },
    { k: 'fixed', title: 'Bills', sub: 'Rent, phone, electricity… monthly or every few weeks, fixed or changing amounts. Not part of the weekly budget; Insights shows which are paid.', add: 'New bill',
      total: canEditPlans() ? `<div class="row total"><span>Bills per month</span><b id="tFixed">${money(planTotal('fixed'), { cents: false })}</b></div>` : '' },
    { k: 'invest', title: 'Invest', sub: 'Set aside first, at the start of each month (TFSA, RRSP, emergency fund…). It comes off what you can spend, so your weekly budgets should fit in what\'s left.', add: 'New invest',
      total: canEditPlans() ? `<div class="row total"><span>Invest per month</span><b id="tInvest">${money(planTotal('invest'), { cents: false })}</b></div>` : '' },
    { k: 'income', title: 'Income', sub: 'Salary, paychecks… monthly or every 2 weeks. Insights compares it with what you expect each month.', add: 'New income',
      total: canEditPlans() ? `<div class="row total"><span>Expected per month</span><b id="tIncome">${money(planTotal('income'), { cents: false })}</b></div>` : '' },
  ];
  const catGroups = GROUPS.map((gr) => {
    const list = cats.filter((c) => kindOf(c) === gr.k);
    return `<h3 class="grp">${gr.title}</h3><p class="hint grp-sub">${gr.sub}</p>
      <div class="card form cat-group" data-kind="${gr.k}">
        ${list.map(catRow).join('') || '<p class="empty small">None yet.</p>'}
        ${gr.total}
      </div>
      ${editable ? `<button class="txt-btn add-cat" data-cat-new="${gr.k}">${icon('plus', 16, 2.4)} ${gr.add}</button>` : ''}`;
  }).join('');

  const activePage = showConnect ? 'data' : page;
  const settingsRow = (id, title, detail, ic) => `<button type="button" class="settings-navrow" data-act="settingsPage" data-page="${id}">
    <span class="settings-nav-icon">${icon(ic, 20)}</span><span class="settings-nav-copy"><b>${title}</b><small>${detail}</small></span>${icon('right', 17)}</button>`;
  const share = isCloud() ? state.snapshot?.share : null;
  const shareDetail = inviteCount ? 'You have an invitation' : share && !share.mine ? `Using ${esc(share.owner || 'someone')}’s budget` : isShared() ? `Shared with ${esc(share.people.filter((p) => p.id !== account.userId()).map((p) => p.name).join(', '))}` : 'Use one budget with someone else';
  const dataWhere = isLocal() ? 'On this device · Private' : isCloud() ? 'Saved in your Hesab account' : isGoogle() ? 'Synced with Google Sheets' : isDemo() ? 'Sample budget' : 'Connected budget';
  const homePage = `
    ${accountUI.card() || `<div class="card settings-account"><span class="settings-account-mark">${icon('gear', 22)}</span><span><b>Hesab budget</b><small>${dataWhere}</small></span></div>`}
    ${isOldSite() ? `<div class="card settings-navlist"><button type="button" class="settings-navrow" data-act="moveGuide">
    <span class="settings-nav-icon">${icon('right', 20)}</span><span class="settings-nav-copy"><b>Move to the new address</b><small>Hesab has a new address</small></span>${icon('right', 17)}</button></div>` : ''}
    <h3 class="grp">Budget</h3><div class="card settings-navlist">${settingsRow('budget', 'Budget setup', 'Spending, bills, investments and income', 'list')}${isDemo() || !account.configured() ? '' : `<button type="button" class="settings-navrow" data-act="sharing">
    <span class="settings-nav-icon">${icon('user', 20)}</span><span class="settings-nav-copy"><b>Sharing</b><small>${shareDetail}</small></span>${icon('right', 17)}</button>`}</div>
    <h3 class="grp">Data</h3><div class="card settings-navlist">${settingsRow('data', 'Data & sync', 'Choose where your budget is saved', 'sync')}${settingsRow('backup', 'Backup & import', 'Move or export your budget', 'shield')}</div>
    <h3 class="grp">Preferences</h3><div class="card settings-navlist">${settingsRow('privacy', 'Updates & privacy', 'Email updates and anonymous usage stats', 'shield')}${settingsRow('about', 'Install & about', 'Install help, app information and version', 'sparkle')}</div>
    ${isDemo() ? '' : `<h3 class="grp">Danger zone</h3><div class="card settings-navlist danger-nav">${settingsRow('data', isCloud() ? 'Change data source' : isRemote() ? 'Disconnect or change data source' : 'Erase local budget', isCloud() ? 'Keep your budget on this device only' : isRemote() ? 'Manage your connected sheet' : 'Remove data from this device', 'close')}</div>`}`;
  const dataPage = `
    <h3 class="grp">Where your data lives</h3><div class="card src-list">
      ${sourceRow('local', 'On this device', 'Free and private. No account needed.', 'phone')}
      ${account.configured() ? sourceRow('cloud', 'Hesab account · Recommended', account.signedIn() ? `Synced on every device you sign in to · ${esc(account.user()?.email || '')}` : 'Sync all your devices and share with someone.', 'user') : ''}
      ${sourceRow('google', 'Google Sheet', `Your budget in a sheet in your own Google Drive.${account.configured() ? ' To share it inside the app, use a Hesab account.' : ''}`, 'sync')}
    </div>
    ${isCloud() ? `<div class="card form g-panel">
      <div class="row"><span>Account</span><b class="ellip">${esc(account.user()?.email || '-')}</b></div>
      <div class="row"><span>Status</span><b class="${canSend() ? 'pos' : 'neg'}">${canSend() ? (pendingCount() ? `${pendingCount()} waiting to sync` : 'Synced') : 'Signed out'}</b></div>
      ${canSend() ? `<button class="row act" data-cloud="sync">${icon('sync', 18)}<span>Sync now</span></button>` : `<button class="row act" data-act="accountSignIn">${icon('user', 18)}<span>Sign in</span></button>`}
    </div>
    <p class="hint">Your budget is saved in your Hesab account and on every phone or computer where you sign in. Signing out removes it from this device; it stays in your account.</p>` : ''}
    ${isGoogle() ? `<div class="card form g-panel">
      <div class="row"><span>Sheet</span><b class="ellip">${esc(state.snapshot?.sheet?.title || gSheet?.name || '-')}</b></div>
      <div class="row"><span>Status</span><b class="${g.hasToken() ? 'pos' : 'neg'}">${g.hasToken() ? (pendingCount() ? `${pendingCount()} waiting to sync` : 'Signed in') : 'Signed out'}</b></div>
      ${g.hasToken() ? '<button class="row act" data-g="sync">' + icon('sync', 18) + '<span>Sync now</span></button>' : '<button class="row act" data-g="signin">' + icon('sync', 18) + '<span>Sign in with Google</span></button>'}
      ${isViewOnly() ? '<div class="row"><span>Access</span><b>View only</b></div>' : account.configured() ? `<button class="row act" data-g="share">${icon('user', 18)}<span>Share this budget</span></button>` : ''}
      <button class="row act" data-g="change">${icon('list', 18)}<span>Use a different sheet</span></button>
      ${state.snapshot?.sheet?.id ? `<a class="row act" href="https://docs.google.com/spreadsheets/d/${esc(state.snapshot.sheet.id)}/edit" target="_blank" rel="noopener">${icon('note', 18)}<span>Open in Google Sheets</span></a>` : ''}
      <button class="txt-btn bad center" id="disconnect">Disconnect Google Sheet</button>
    </div>` : isRemote() && !isCloud() ? '<button class="txt-btn bad center" id="disconnect">Disconnect data source</button>' : ''}
    ${(isGoogle() && isViewOnly()) || isDemo() ? '' : '<button class="txt-btn small center" id="joinOther">' + icon('user', 16) + ' Join a budget someone shared with me</button>'}
    ${m === 'sheet' || showConnect || install.isNativeApp() ? '' : '<button class="txt-btn small center" id="showScript">Advanced: connect with an Apps Script link</button>'}
    <div id="sheetForm" ${m === 'sheet' || showConnect ? '' : 'hidden'}><div class="card form">
      <label><span>Script URL</span><input id="sUrl" type="url" inputmode="url" placeholder="https://script.google.com/macros/s/./exec" value="${esc(store.get(LS.url) || '')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label><span>Token</span><input id="sTok" type="password" placeholder="From setupToken() in Apps Script" value="${esc(store.get(LS.token) || '')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    </div><p class="hint">${m === 'sheet' ? `Connected · ${state.snapshot.transactions.length} transactions` : 'Deploy Code.gs from your sheet as a Web app, then paste its URL and token.'}</p><button class="primary" id="connect">${m === 'sheet' ? 'Save & reconnect' : 'Connect'}</button></div>
    ${isDemo() ? '<p class="hint">You are looking at sample data. Pick where to keep your own budget.</p>' : ''}
    ${local ? '<button class="txt-btn bad center" id="eraseAll">Erase all data on this device</button>' : ''}`;
  const budgetPage = `<p class="hint">Set up each part of your budget below.</p>${catGroups}
    ${editable ? '<p class="hint">Drag to reorder. Tap a category name to rename, move or delete it.</p>' : ''}
    <p class="hint">${isRemote() && !editable ? 'Budget changes are written to the Budget tab of your sheet. Categories come from its Categories tab.' : isGoogle() ? 'Changes are saved to your Google Sheet.' : ''}</p>`;
  const backupPage = `${isDemo() ? '<p class="hint">Backups are available after you choose where to keep your own budget.</p>' : `<h3 class="grp">Backup & moving phones</h3><div class="card form">
      <button class="row act" id="backupSave">${icon('shield', 18)}<span>Save full backup</span></button>
      ${local ? `<label class="row act">${icon('sync', 18)}<span>Restore from backup</span><input type="file" id="backupLoad" accept=".json,application/json" hidden></label>` : ''}
      <button class="row act" id="exportCsv">${icon('note', 18)}<span>Export CSV</span></button>
      ${local ? `<label class="row act">${icon('list', 18)}<span>Import CSV</span><input type="file" id="importCsv" accept=".csv,text/csv" hidden></label>` : ''}
    </div><p class="hint">${local ? '<b>Full backup</b> keeps entries, categories and budgets. Save it here, then restore it on the new phone. CSV is for spreadsheets and bank exports.' : 'Save a full backup, or download entries as CSV.'}</p>`}`;
  const privacyPage = `<h3 class="grp">Updates & privacy</h3><div class="card form">
      ${track.signedUpEmail() ? `<div class="row"><span>Updates</span><b class="muted ellip">${esc(track.signedUpEmail())}</b></div>` : `<label><span>Email</span><input id="upEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com"></label><button class="row act" id="upSend">${icon('check', 18)}<span>Email me about new features</span></button>`}
      <label class="row toggle"><span>Share anonymous usage stats</span><input type="checkbox" id="anaToggle" ${track.analyticsOn() ? 'checked' : ''}></label>
      <a class="row act" href="privacy.html" target="_blank" rel="noopener">${icon('shield', 18)}<span>Privacy policy</span></a>
    </div><p class="hint">Your email is optional and only used for occasional Hesab news. Usage stats are anonymous: never your money, entries or name.</p>`;
  const aboutPage = `<h3 class="grp">Install on a phone</h3><div class="card install-card">${install.installGuideHTML({ showQR: true })}</div>
    <p class="hint">Share this link with anyone. Each person's data stays on their own phone.</p>
    <h3 class="grp">About Hesab</h3><div class="card form"><div class="row"><span>Budget year</span><b>${e.year}</b></div><div class="row"><span>Weeks</span><b>Mon - Sun · ${e.weeks} this year</b></div>
    <a class="row act" href="home.html" target="_blank" rel="noopener">${icon('sparkle', 18)}<span>About Hesab</span></a><div class="row"><span>Version</span><b>${esc(track.VERSION)}</b></div></div>`;
  const titles = { home: 'Settings', account: 'Account', budget: 'Budget setup', data: 'Data & sync', backup: 'Backup & import', privacy: 'Updates & privacy', about: 'Install & about' };
  const accountPage = activePage === 'account' ? accountUI.page({ dataWhere }) : '';
  const pageContent = ({ home: homePage, account: accountPage, budget: budgetPage, data: dataPage, backup: backupPage, privacy: privacyPage, about: aboutPage })[activePage] || homePage;
  const html = `${asPage
    ? `<header class="hdr settings-header">${activePage === 'home' ? `<div class="hdr-row"><div><p class="eyebrow">YOUR BUDGET</p><h1>Settings</h1></div></div>` : `<button type="button" class="settings-back" data-act="settingsBack">‹ <span>Settings</span></button><h1>${titles[activePage]}</h1>`}</header>`
    : '<div class="sheet-h"><span style="width:56px"></span><b>Settings</b><button class="txt-btn" data-close>Done</button></div>'}
    <div class="${asPage ? 'settings-scroll' : 'sheet-scroll'}">${pageContent}</div>`;
  const onMount = (wrap) => {
      if (activePage === 'account') accountUI.mount(wrap);
      wrap.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => {
        const target = b.dataset.src;
        if (target === m) return;
        if (target === 'google') { googleSheetChooser(); return; }
        if (target === 'cloud') { connectCloud(); return; }
        if (m === 'local') return;
        if (isRemote()) {
          const n = state.snapshot.transactions.length;
          if (!confirm(isCloud() ? `Keep your ${n} entries, categories and budget on this device only and stop syncing? They stay in your Hesab account too.` : `Copy your ${n} entries, categories and budget from the sheet to this device and stop syncing? Your sheet is not changed.`)) return;
          const copy = structuredClone(state.snapshot);
          delete copy.share;
          copy.transactions.forEach((t) => { t.row = 0; t.id = newId(); });
          closeSheet(); useMode('local', copy); toast(`Copied ${n} entries to this device`);
          return;
        }
        closeSheet(); startFresh();
      }));

      wrap.querySelectorAll('[data-cloud="sync"]').forEach((b) => b.addEventListener('click', () => refresh()));
      $('#showScript', wrap)?.addEventListener('click', (ev) => { ev.currentTarget.hidden = true; $('#sheetForm', wrap).hidden = false; $('#sUrl', wrap).focus(); });
      $('#joinOther', wrap)?.addEventListener('click', () => joinShared());
      wrap.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => {
        const act = b.dataset.g;
        if (act === 'sync') { closeSheet(); refresh(); }
        if (act === 'signin') g.signIn({ after: 'sync' });
        if (act === 'change') googleSheetChooser();
        if (act === 'share') shareSheet();
      }));
      $('#upSend', wrap)?.addEventListener('click', async () => {
        try { await track.signUp($('#upEmail', wrap).value, mode()); toast('Thanks! You’re on the list'); settingsSheet(); }
        catch (err) { toast(err.message, 'bad'); }
      });
      $('#anaToggle', wrap)?.addEventListener('change', (ev) => { track.setAnalytics(ev.target.checked); toast(ev.target.checked ? 'Thanks for helping improve Hesab' : 'Usage stats turned off'); });

      $('#connect', wrap)?.addEventListener('click', async (ev) => {
        const url = $('#sUrl', wrap).value.trim(), token = $('#sTok', wrap).value.trim();
        if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { toast('Paste the Web app URL from Apps Script (it ends with /exec).', 'bad'); return; }
        if (!token) { toast('Paste the token from setupToken().', 'bad'); return; }
        if (isLocal() && state.snapshot.transactions.length &&
          !confirm('Switch to your Google Sheet? Entries saved on this device stay here, but the app will show the sheet. Export a backup first if you want to keep them.')) return;
        const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Connecting…';
        try {
          const snap = await new Api(url, token).bootstrap();
          store.set(LS.url, url); store.set(LS.token, token); store.set(LS.mode, 'sheet');
          state.synced = new Date().toISOString(); store.set(LS.synced, state.synced);
          setSnapshot(snap); closeSheet(); render(); toast(`Connected · ${snap.transactions.length} transactions`);
        } catch (err) {
          toast(err.message, 'bad'); btn.disabled = false; btn.textContent = 'Connect';
        }
      });

      wrap.querySelectorAll('[data-target]').forEach((inp) => inp.addEventListener('change', async () => {
        const v = Math.max(0, Math.round(Number(inp.value) * 100) / 100 || 0);
        inp.value = v;
        await setTarget(inp.dataset.target, v);
        $('#tTotal', wrap).textContent = money(state.engine.weeklyTargetTotal, { cents: false });
      }));
      wrap.querySelectorAll('[data-plan]').forEach((inp) => inp.addEventListener('change', async () => {
        const v = Math.max(0, Math.round(Number(inp.value) * 100) / 100 || 0);
        inp.value = v;
        await setPlan(inp.dataset.plan, v);
        const sumKind = (k) => [...wrap.querySelectorAll(`[data-plan][data-kind="${k}"]`)].reduce((t, x) => t + (Number(x.value) || 0) * (Number(x.dataset.mult) || 1), 0);
        if ($('#tFixed', wrap)) $('#tFixed', wrap).textContent = money(sumKind('fixed'), { cents: false });
        if ($('#tInvest', wrap)) $('#tInvest', wrap).textContent = money(sumKind('invest'), { cents: false });
        if ($('#tIncome', wrap)) $('#tIncome', wrap).textContent = money(sumKind('income'), { cents: false });
      }));
      wrap.querySelectorAll('[data-cat-new]').forEach((b) => b.addEventListener('click', () => categorySheet(null, b.dataset.catNew)));
      wrap.querySelectorAll('[data-cat-edit]').forEach((b) => b.addEventListener('click', () => categorySheet(b.dataset.catEdit || null)));
      if (editable) wrap.querySelectorAll('.cat-group').forEach((list) => enableReorder(list, () => {
        reorderCategories([...wrap.querySelectorAll('.cat-group .row[data-name]')].map((r) => r.dataset.name));
        toast('Order saved');
      }));

      $('#exportCsv', wrap)?.addEventListener('click', () => saveAndTell(`hesab-${todayISO()}.csv`, toCSV(state.snapshot), 'text/csv', 'CSV saved'));
      $('#backupSave', wrap)?.addEventListener('click', saveBackup);
      $('#backupLoad', wrap)?.addEventListener('change', async (ev) => {
        const file = ev.target.files?.[0]; if (!file) return;
        try {
          const text = await file.text();
          const snap = fromBackup(text);
          const n = state.snapshot.transactions.length;
          if (n && !confirm(`Replace the ${n} entries on this phone with the backup (${snap.transactions.length} entries)?`)) return;
          try { lists.importData(JSON.parse(text).data?.lists); } catch {}
          closeSheet(); useMode('local', snap); toast(`Restored ${snap.transactions.length} entries`);
        } catch (err) { toast(err.message, 'bad'); }
      });
      $('#importCsv', wrap)?.addEventListener('change', async (ev) => {
        const file = ev.target.files?.[0]; if (!file) return;
        try {
          const snap = structuredClone(state.snapshot);
          const n = importCSV(snap, await file.text());
          setSnapshot(snap, { keepWeek: true }); closeSheet(); render();
          toast(n ? `Imported ${n} entries` : 'Nothing new to import');
        } catch (err) { toast(err.message, 'bad'); }
      });
      $('#eraseAll', wrap)?.addEventListener('click', () => {
        if (!confirm('Erase every entry, category and budget on this device? This cannot be undone. Export a backup first if you might need it.')) return;
        clearLocal(); store.set(LS.mode, null); closeSheet(); state.snapshot = null; state.engine = null; render();
      });
      $('#disconnect', wrap)?.addEventListener('click', () => {
        if (pendingCount() && !confirm(`${pendingCount()} change(s) haven't reached your sheet yet and will be lost. Disconnect anyway?`)) return;
        if (!confirm('Disconnect this phone from your sheet? Your sheet is not changed.')) return;
        if (isGoogle()) { g.signOut(); sheetsClient = null; }
        [LS.url, LS.token, LS.cache, LS.synced, LS.mode, LS.queue].forEach((k) => store.set(k, null));
        state.synced = null; state.snapshot = null; state.engine = null; closeSheet(); render();
      });
    };
  if (asPage) {
    view().innerHTML = html;
    onMount(view());
  } else {
    openSheet(html, { cls: 'tall', onMount });
  }
}

/** Average times per month an amount happens (weekly items ≈ 4.33, every 2 weeks ≈ 2.17). */
const perMonth = (name) => { const r = state.engine.repeats[name]; return r?.kind === 'weeks' && !r.varies ? 52 / 12 / r.every : 1; };
const unitOf = (name) => { const r = state.engine.repeats[name]; return r?.varies ? '~/mo' : r?.kind === 'weeks' ? (r.every === 1 ? '/wk' : `/${r.every}wk`) : '/mo'; };

function categorySheet(name, newKind = 'variable') {
  const c = name ? catByName(name) : null;
  const used = c ? state.snapshot.transactions.filter((t) => t.category === c.name).length : 0;
  let kind = c ? kindOf(c) : newKind;
  const html = `
    <div class="sheet-h"><button class="txt-btn" data-back>Back</button><b>${c ? 'Edit category' : 'New category'}</b><button class="txt-btn" id="catSave">Save</button></div>
    <div class="cat-preview" id="catPrev">${catIcon(c?.name || 'New', 64)}</div>
    <div class="card form">
      <label><span>Name</span><input id="catName" value="${esc(c?.name || '')}" placeholder="e.g. Pets" maxlength="40" autocomplete="off"></label>
    </div>
    <div class="seg small" id="catKind" style="margin-top:12px">${['variable', 'fixed', 'invest', 'income'].map((k) => `<button data-k="${k}">${KIND_GROUP[k]}</button>`).join('')}</div>
    <div class="card form" id="catBudget">
      <label><span>Weekly budget</span><span class="money-in">$<input id="catTarget" type="number" inputmode="decimal" min="0" value="${c ? state.engine.targets[c.name] || 0 : 0}"></span></label>
    </div>
    <div class="card form" id="catPlan" ${canEditPlans() ? '' : 'data-off'}>
      <label><span id="catPlanL">Monthly amount</span><span class="money-in">$<input id="catPlanV" type="number" inputmode="decimal" min="0" value="${c ? state.engine.plans[c.name] || 0 : 0}"></span></label>
      ${canAutoAdd() ? (() => {
        const r = c ? state.engine.repeats[c.name] : null;
        const sel = !r ? (!c && newKind === 'invest' ? 'month' : 'off') : r.kind === 'none' ? 'off' : r.kind === 'month' ? 'month' : `w${r.every}`;
        return `<label><span>Repeats</span><select id="catRep" class="select">${[['off', 'Not automatically'], ['month', 'Every month'], ['w2', 'Every 2 weeks'], ['w1', 'Every week']].map(([v, l]) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label id="catDayRow"><span>On day</span><select id="catDay" class="select">${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${(r?.kind === 'month' ? r.day : 1) === d ? 'selected' : ''}>${ordinal(d)} of the month</option>`).join('')}</select></label>
      <label id="catFromRow"><span>One pay date</span><input type="date" id="catFrom" value="${r?.kind === 'weeks' ? r.from : todayISO()}"></label>
      <label class="toggle"><span>Amount changes each time</span><input type="checkbox" id="catVaries" ${r?.varies ? 'checked' : ''}></label>`;
      })() : ''}
    </div>
    <p class="hint" id="catHint"></p>
    <p class="hint" id="catVaryHint" hidden>The amount is different each time (like electricity), so Hesab won't record it by itself. On its date it shows “Enter amount” in Insights; tap ✓ and type what you paid. Leave the usual amount at 0 to use your average of the last 3 months.</p>
    ${c && used ? `<div id="moveBox" hidden>
        <h3 class="grp">Move ${used} entr${used === 1 ? 'y' : 'ies'} to</h3>
        <div class="card form"><label><span>Category</span><select id="moveTo" class="select">
          ${categories().filter((x) => x.name !== c.name).sort((a, b) => (kindOf(a) === kindOf(c) ? 0 : 1) - (kindOf(b) === kindOf(c) ? 0 : 1)).map((x) => `<option value="${esc(x.name)}">${esc(x.name)} · ${KIND_LABEL[kindOf(x)]}</option>`).join('')}
        </select></label></div>
        <button class="primary danger" id="catDelMove">Move entries & delete</button>
      </div>` : ''}
    ${c ? `<button class="txt-btn bad center" id="catDel">Delete category</button>
      ${used ? `<p class="hint center">Used by ${used} entr${used === 1 ? 'y' : 'ies'}. You'll choose where they go.</p>` : ''}` : ''}`;

  openSheet(html, {
    onMount(wrap) {
      const paint = () => {
        wrap.querySelectorAll('#catKind button').forEach((b) => b.classList.toggle('on', b.dataset.k === kind));
        $('#catBudget', wrap).hidden = kind !== 'variable';
        $('#catPlan', wrap).hidden = kind === 'variable' || $('#catPlan', wrap).hasAttribute('data-off');
        $('#catPlanL', wrap).textContent = kind === 'income' ? 'Expected per month' : kind === 'invest' ? 'Set aside per month' : 'Planned per month';
        const rv = $('#catRep', wrap)?.value || 'off';
        if ($('#catRep', wrap)) {
          $('#catDayRow', wrap).hidden = rv !== 'month';
          $('#catFromRow', wrap).hidden = !rv.startsWith('w');
        }
        if (rv.startsWith('w')) $('#catPlanL', wrap).textContent = kind === 'income' ? 'Each payment' : 'Each time';
        if ($('#catVaries', wrap)?.checked) $('#catPlanL', wrap).textContent = 'Usual amount';
        if ($('#catVaryHint', wrap)) $('#catVaryHint', wrap).hidden = !$('#catVaries', wrap)?.checked;
        $('#catHint', wrap).textContent = kind === 'variable' ? 'Everyday spending with a weekly budget. Shown in the weekly report.'
          : kind === 'invest' ? 'Money you set aside first, at the start of the month (TFSA, RRSP, emergency fund…). It comes off what you can spend. Default: recorded on the 1st; change the amount of any month by editing its entry.'
          : kind === 'fixed' ? 'Regular bills like rent or phone. Not part of the weekly budget. Choose how often it repeats and it is recorded by itself on its dates, or tap ✓ in Insights when it is paid.'
          : 'Money coming in. Choose how often it repeats (every month, every 2 weeks…) and it is recorded by itself, or tap ✓ in Insights when it arrives.';
        $('#catPrev', wrap).innerHTML = catIcon($('#catName', wrap).value || 'New', 64);
      };
      $('#catKind', wrap).addEventListener('click', (ev) => { const b = ev.target.closest('[data-k]'); if (b) { kind = b.dataset.k; paint(); } });
      $('#catName', wrap).addEventListener('input', paint);
      $('#catRep', wrap)?.addEventListener('change', paint);
      $('#catVaries', wrap)?.addEventListener('change', paint);
      wrap.querySelector('[data-back]').addEventListener('click', () => settingsSheet());
      $('#catSave', wrap).addEventListener('click', () => {
        const err = saveCategory(c?.name || null, { name: $('#catName', wrap).value, kind, target: $('#catTarget', wrap).value, plan: $('#catPlanV', wrap).value,
          repeat: (() => {
            const rv = $('#catRep', wrap)?.value || 'off', varies = !!$('#catVaries', wrap)?.checked;
            // keep the month it first started repeating; a new repeat starts this month
            const since = (c && state.engine.repeats[c.name]?.since) || todayISO().slice(0, 7);
            const r = rv === 'month' ? { kind: 'month', day: Number($('#catDay', wrap).value), varies, since }
              : rv.startsWith('w') ? { kind: 'weeks', every: Number(rv.slice(1)), from: $('#catFrom', wrap).value || todayISO(), varies }
              : varies ? { kind: 'none', varies, since } : null;
            return repeatValue(r);
          })() });
        if (err) { toast(err, 'bad'); return; }
        settingsSheet();
      });
      $('#catDel', wrap)?.addEventListener('click', (ev) => {
        if (used) { $('#moveBox', wrap).hidden = false; ev.currentTarget.hidden = true; $('#moveBox', wrap).scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
        if (!confirm(`Delete “${c.name}”?`)) return;
        deleteCategory(c.name); settingsSheet(); toast('Category deleted');
      });
      $('#catDelMove', wrap)?.addEventListener('click', () => {
        const to = $('#moveTo', wrap).value;
        if (!to || !confirm(`Move ${used} entr${used === 1 ? 'y' : 'ies'} from “${c.name}” to “${to}” and delete “${c.name}”?`)) return;
        deleteCategory(c.name, to); settingsSheet(); toast(`Moved to ${to}`);
      });
      paint();
    },
  });
}

// ---- welcome ----

/** Someone new: asks the setup questions, then hands over the finished budget (or the standard one if skipped). */
function setUpBudget(use) {
  openSetup({ onDone: use, onSkip: () => use(starterSnapshot()) });
}

function startFresh() {
  setUpBudget((snap) => {
    state.tab = 'insights';
    useMode('local', snap);
    window.scrollTo({ top: 0 });
    toast('Your budget is ready. Tap + to add an expense.');
    autoAdd();
  });
}

/** Ways to start that few people need, kept off the first screen. */
function welcomeMoreSheet() {
  const row = (ic, title, sub) => `<span class="settings-nav-icon">${icon(ic, 20)}</span><span class="settings-nav-copy"><b>${title}</b><small>${sub}</small></span>${icon('right', 17)}`;
  openSheet(`
    <div class="sheet-h"><span style="width:56px"></span><b>More options</b><button type="button" class="txt-btn" data-close>Cancel</button></div>
    <div class="card list">
      <button type="button" class="settings-navrow" data-more="sample">${row('eye', 'Try it with sample data', 'Look around first; nothing is saved')}</button>
      <label class="settings-navrow restore">${row('shield', 'Restore from a backup', 'Open a backup file you saved from Hesab')}<input type="file" id="welcomeRestore" accept=".json,application/json" hidden></label>
      <button type="button" class="settings-navrow" data-more="google">${row('sync', 'Use a Google Sheet', 'Keep your budget in your own Google Drive')}</button>
    </div>`, { onMount: (wrap) => wrap.querySelectorAll('[data-more]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.more === 'sample') { closeSheet(true); useMode('demo', demoSnapshot()); return; }
    if (!state.engine) setSnapshot(starterSnapshot());
    googleSheetChooser();
  })) });
}

function welcomeView() {
  return `<section class="welcome">
    <div class="w-logo"><img src="hesab-icon.svg" alt="Hesab logo" width="88" height="88"></div>
    <h1>Hesab</h1>
    <p class="w-lead">A calm weekly budget. See what's left, spend with confidence, and watch your savings grow.</p>
    <ul class="w-points">
      <li>${icon('ring', 20)}<span><b>Weekly room to spend</b> per category, with overspending carried forward</span></li>
      <li>${icon('chart', 20)}<span><b>Clear insights</b>: pace, a monthly report, what's left to save, and yearly cash flow</span></li>
      <li>${icon('shield', 20)}<span><b>Private by default</b>: your data stays on this phone</span></li>
    </ul>
    ${moving.welcomeHTML()}
    <div class="w-actions">
      <button class="primary" data-act="start">Start my budget</button>
      ${account.configured() ? `<button class="ghost" data-act="welcomeSignIn">Sign in</button>
      <p class="hint center">Did someone share a budget with you? Sign in and it’s there.</p>` : ''}
      <button class="txt-btn center" data-act="welcomeMore">More options</button>
    </div>
    ${!install.isMobile ? `<div class="w-qr">${install.qrSVG(install.appURL(), 112)}<p><b>Using a computer?</b><small>Scan to open Hesab on your phone and add it to the Home Screen.</small></p></div>`
      : !install.isStandalone() && !isOldSite() ? `<button class="w-install" data-act="installGuide">${icon('phone', 18)}<span>How to install on this phone</span>${icon('right', 14)}</button>` : ''}
  </section>`;
}

// ───────────────────────────────────────────── toast

let toastTimer;
function toast(msg, tone = '') {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.className = `toast ${tone}`;
  el.innerHTML = `${tone === 'bad' ? '' : icon('check', 18, 2.6)}<span>${esc(msg)}</span>`;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), tone === 'bad' ? 4200 : 2200);
}

// ───────────────────────────────────────────── native feel

// No long-press menu (copy / look up) outside text fields, and no image dragging, like a phone app.
document.addEventListener('contextmenu', (ev) => { if (!ev.target.closest('input, textarea, select')) ev.preventDefault(); });
document.addEventListener('dragstart', (ev) => { if (ev.target.closest('img, svg, a')) ev.preventDefault(); });
// Double-tap zoom is off through CSS (touch-action: manipulation); iOS ignores user-scalable=no for pinch, so stop it here.
document.addEventListener('gesturestart', (ev) => ev.preventDefault());
// A stray selection (e.g. from a long press that started on text) is cleared on the next tap.
document.addEventListener('touchstart', (ev) => {
  if (ev.target.closest('input, textarea, select')) return;
  const sel = window.getSelection?.();
  if (sel && !sel.isCollapsed) sel.removeAllRanges();
}, { passive: true });

// ───────────────────────────────────────────── events

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-act]');
  if (t && t.closest('.sheet') && t.dataset.act === 'shareLink') { install.shareLink().then((r) => r === 'copied' && toast('Link copied')); return; }
  if (t && t.closest('.sheet') && t.dataset.act === 'edit') { const tx = state.snapshot.transactions.find((x) => x.id === t.dataset.id); if (tx) entrySheet(tx); return; }
  if (!t || t.closest('.sheet')) {
    const tab = ev.target.closest('.tab');
    if (tab) {
      // tapping Lists again while a list is open goes back to all lists
      if (tab.dataset.tab === 'lists' && (state.tab !== 'lists' || lists.isOpen())) lists.close();
      state.tab = tab.dataset.tab;
      if (state.tab === 'settings') state.settingsPage = 'home';
      render(); window.scrollTo({ top: 0 });
    }
    const bar = ev.target.closest('#weekBars .wbar');
    if (bar) { state.week = Number(bar.dataset.week); render(); }
    const cell = ev.target.closest('.hm[data-day]');
    if (cell) { const info = $('#hmInfo'); if (info) info.textContent = `${shortDate(cell.dataset.day)} · ${money(Number(cell.dataset.v))}`; dayEntries(cell.dataset.day); }
    return;
  }
  const act = t.dataset.act, e = state.engine;
  if (!e && !['start', 'connectSheet', 'installGuide', 'shareLink', 'welcomeSignIn', 'welcomeMore', 'accountSignIn'].includes(act)) return;
  switch (act) {
    case 'settings': state.tab = 'settings'; state.settingsPage = 'home'; render(); window.scrollTo({ top: 0 }); break;
    case 'settingsPage': state.settingsPage = t.dataset.page; render(); window.scrollTo({ top: 0 }); break;
    case 'settingsBack': state.settingsPage = 'home'; render(); window.scrollTo({ top: 0 }); break;
    case 'accountSignIn': accountUI.openAuth('signin'); break;
    case 'welcomeSignIn': connectCloud(); break;
    case 'welcomeMore': welcomeMoreSheet(); break;
    case 'welcome': store.set(LS.mode, null); state.snapshot = null; state.engine = null; render(); window.scrollTo({ top: 0 }); break;
    case 'start': startFresh(); break;
    case 'installGuide': installSheet(); break;
    case 'installNow': install.promptInstall().then((ok) => { if (ok) toast('Hesab is installed'); renderInstallBanner(); }); break;
    case 'moveGuide': moveSheet(); break;
    case 'moveLater': moving.later(); renderInstallBanner(); break;
    case 'dismissInstall': install.dismissBanner(); renderInstallBanner(); break;
    case 'shareLink': install.shareLink().then((r) => r === 'copied' && toast('Link copied')); break;
    case 'connectSheet': setSnapshot(starterSnapshot()); state.tab = 'settings'; state.settingsPage = 'data'; render(); settingsSheet({ showConnect: true, asPage: true }); window.scrollTo({ top: 0 }); break;
    case 'sharing': shareSheet(); break;
    case 'gsignin': g.signIn({ after: 'sync' }); break;
    case 'sync': refresh(); break;
    case 'prevWeek': state.week = Math.max(1, state.week - 1); render(); break;
    case 'nextWeek': state.week = Math.min(e.weeks, state.week + 1); render(); break;
    case 'prevMonth': state.month = Math.max(1, state.month - 1); render(); break;
    case 'nextMonth': state.month = Math.min(12, state.month + 1); render(); break;
    case 'reviewEst': {
      const ym = t.dataset.ym;
      const entries = newestFirst().filter((entry) => isEstimated(entry) && entry.date.slice(0, 7) === ym);
      entriesSheet('Filled in for you', 'Check each one', entries);
      break;
    }
    case 'investExtra': {
      const ym = t.dataset.ym, today = todayISO();
      const days = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
      const cat = categories().find(isInvest);
      if (cat) entrySheet(null, { category: cat.name, date: today.slice(0, 7) === ym ? today : `${ym}-${String(days).padStart(2, '0')}`, amount: Number(t.dataset.amt), note: 'Extra' });
      break;
    }
    case 'markPaid': markPaid(t.dataset.cat, t.dataset.ym); break;
    case 'catTx': categoryEntries(t.dataset.cat, t.dataset.from, t.dataset.to); break;
    case 'paceDay': state.paceSelection = { category: t.dataset.cat, day: t.dataset.day }; render(); break;
    case 'paceCategory': state.paceSelection = { category: t.dataset.cat, days: (t.dataset.days || '').split(',').filter(Boolean) }; render(); break;
    case 'paceClose': state.paceSelection = null; render(); break;
    case 'tab': state.tab = t.dataset.tab; if (state.tab === 'settings') state.settingsPage = 'home'; render(); window.scrollTo({ top: 0 }); break;
    case 'filter': state.filter = t.dataset.f; render(); break;
    case 'insights': state.insights = t.dataset.m; render(); window.scrollTo({ top: 0 }); break;
    case 'carry': {
      const key = t.dataset.period === 'month' ? 'monthCarry' : 'insightCarry';
      state[key] = !state[key];
      store.set(`hesab.${key}`, state[key] ? '1' : '0');
      render();
      break;
    }
    case 'edit': { const tx = state.snapshot.transactions.find((x) => x.id === t.dataset.id); if (tx) entrySheet(tx); break; }
  }
});

document.addEventListener('keydown', (ev) => {
  const button = ev.target.closest('.pace-over[data-act], .pace-category-label[data-act], .donut circle[data-act]');
  if (!button || !['Enter', ' '].includes(ev.key)) return;
  ev.preventDefault();
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});

document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'search') return;
  state.search = ev.target.value;
  const { items, groups } = activityData();
  $('#groups').innerHTML = groupsHTML(groups);
  $('#actCount').textContent = countLabel(items.length);
});

/** Android's Back button (MainActivity calls it): closes the top thing. False: nothing to close, leave the app. */
window.hesabBack = () => {
  const wrap = $('.sheet-wrap');
  if (wrap) { if (!wrap.querySelector('.busy-panel')) closeSheet(); return true; }
  const setupBack = $('.setup .su-back');
  if (setupBack) { setupBack.click(); return true; }
  if (!mode()) return false;
  const listBack = state.tab === 'lists' && $('#view [data-l="back"]');
  if (listBack) { listBack.click(); return true; } // also tidies up empty items
  if (state.tab === 'settings' && state.settingsPage !== 'home') state.settingsPage = 'home';
  else if (state.tab !== 'insights') state.tab = 'insights';
  else return false;
  render(); window.scrollTo({ top: 0 });
  return true;
};

$('#fab').addEventListener('click', () => entrySheet());
lists.init(() => render());
document.addEventListener('change', async (ev) => {
  if (ev.target.id !== 'welcomeRestore') return;
  const file = ev.target.files?.[0]; if (!file) return;
  try { const text = await file.text(); const snap = fromBackup(text); try { lists.importData(JSON.parse(text).data?.lists); } catch {} closeSheet(true); useMode('local', snap); toast(`Welcome back · ${snap.transactions.length} entries restored`); }
  catch (err) { toast(err.message, 'bad'); }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  // Back from confirming a shared sheet in the browser.
  if (confirmedOutside && pendingJoin()?.id === confirmedOutside && g.hasToken()) { finishJoin(); return; }
  refresh({ quiet: true });
  checkInvites();
});

// ───────────────────────────────────────────── account

function startAccounts() {
  if (!account.configured()) return;
  accountUI.setup({ openSheet, closeSheet, toast, beforeSignOut, afterSignOut, deleteNote });
  account.onChange((event) => {
    if (!['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED', 'PROFILE'].includes(event)) return;
    renderTabPerson();
    if (event === 'SIGNED_OUT' && state.settingsPage === 'account') state.settingsPage = 'home';
    if (event === 'SIGNED_IN') setTimeout(afterSignIn, 0);
    if (event === 'SIGNED_OUT') { stopWatching(); inviteCount = 0; }
    // Re-draw, unless someone is typing.
    if (mode() && !document.activeElement?.closest('#view input')) render();
  });
  account.onPasswordRecovery(() => accountUI.passwordSheet({ recovery: true }));
  account.init().then((linkError) => {
    if (linkError) toast(linkError, 'bad');
    accountUI.afterRedirect();
    if (account.signedIn()) { watchBudget(); checkInvites(); }
    if (isCloud()) refresh({ quiet: true });
    // Reloaded in the middle of setting up a new account: carry on where they were.
    else if (!mode() && account.signedIn() && loadDraft() && !sessionStorage.getItem(WANT_CLOUD)) connectCloud();
  });
}

// ───────────────────────────────────────────── budget in the Hesab account

const WANT_CLOUD = 'hesab.wantCloud'; // "sign in, then use the account": survives the trip to Google's sign-in page

async function afterSignIn() {
  watchBudget();
  // Signed in to join someone's budget: that comes before setting up or moving a budget.
  if (askedRecently(WANT_JOIN)) {
    sessionStorage.removeItem(WANT_JOIN);
    if (!(await checkInvites({ asked: true }))) joinShared();
    return;
  }
  if (isLocal() && !askedRecently(WANT_CLOUD) && await checkInvites()) return;
  // Asked for in the last half hour (an abandoned sign-in sheet doesn't count later).
  if (askedRecently(WANT_CLOUD)) { connectCloud(); return; }
  if (isLocal() && state.snapshot) { offerCloud(); return; }
  if (!isCloud()) return;
  // Someone else signed in on this device: their budget replaces the one shown.
  if (store.get(LS.cloudUser) !== account.userId()) { forgetCloudBudget(); connectCloud(); return; }
  refresh({ quiet: true });
}

/** Signed in with a budget that is only on this device: offer once (per account) to keep it in the account. */
function offerCloud() {
  const key = 'hesab.cloudOffer.' + account.userId();
  if (store.get(key)) return;
  const n = state.snapshot.transactions.length;
  openSheet(`
    <div class="sheet-scroll auth center-panel">
      <span class="auth-icon">${icon('sync', 28)}</span>
      <h2 class="auth-title">Save your budget to your account?</h2>
      <p class="auth-lead">Your budget${n ? ` (${n} ${n === 1 ? 'entry' : 'entries'})` : ''} is only on this device right now. Keep it in your Hesab account to have it on every phone and computer you sign in to, and to get it back if this device is lost.</p>
      <button class="primary" id="offerYes">Save to my account</button>
      <button class="ghost" id="offerNo">Not now</button>
      <p class="hint">You can do this later in Settings → Data &amp; sync.</p>
    </div>`, { onMount: (wrap) => {
    $('#offerYes', wrap).addEventListener('click', () => { store.set(key, '1'); connectCloud(); });
    $('#offerNo', wrap).addEventListener('click', () => { store.set(key, '1'); closeSheet(); });
  } });
}

function busySheet(text) {
  openSheet(`<div class="sheet-scroll auth center-panel busy-panel"><span class="startup-spinner" aria-hidden="true"></span><p class="auth-lead" role="status">${esc(text)}</p></div>`);
}

/** Uses the Hesab account as the data source: uploads this device's budget, or downloads the account's. */
async function connectCloud({ skipInvites = false } = {}) {
  if (!account.configured()) return;
  if (!account.signedIn()) {
    sessionStorage.setItem(WANT_CLOUD, String(Date.now()));
    accountUI.openAuth('signin');
    return;
  }
  sessionStorage.removeItem(WANT_CLOUD);
  const uid = account.userId();
  const client = new CloudClient(() => state.snapshot);
  // This device's own budget, if it has one worth keeping (sample data isn't).
  const here = mode() && !isDemo() && state.snapshot ? structuredClone(state.snapshot) : null;
  const hereCount = here?.transactions.length || 0;
  if (isGoogle() && pendingCount() && !confirm(`${pendingCount()} change(s) haven't reached your Google Sheet yet. They are included in the budget you move to your account, but not in the sheet. Continue?`)) return;

  busySheet('Checking your Hesab account…');
  let budgets, invites;
  try { [budgets, invites] = await Promise.all([client.list(), client.invites()]); } catch (err) { closeSheet(); toast(err.message, 'bad'); return; }
  // Someone invited this person: ask that first, before they set up a budget they may not need.
  if (invites.length && !skipInvites && !askedRecently(WANT_SHARE)) {
    sharing.invitationSheet(sharingApp, invites[0], { note: inviteNote(), later: () => connectCloud({ skipInvites: true }) });
    return;
  }
  const own = budgets.find((b) => b.mine);
  // Sharing starts from the person's own budget.
  const existing = (askedRecently(WANT_SHARE) && own) || budgets.find((b) => b.active) || own || (here ? null : budgets[0]);

  if (own && hereCount && !isCloud()) {
    client.budgetId = own.id;
    let theirs = 0;
    try { theirs = await client.count(); } catch {}
    openSheet(`
      <div class="sheet-h"><button type="button" class="txt-btn" data-close>Cancel</button><b></b><span style="width:56px"></span></div>
      <div class="sheet-scroll auth">
        <h2 class="auth-title">Your account already has a budget</h2>
        <p class="auth-lead">Your Hesab account has a budget with <b>${theirs} ${theirs === 1 ? 'entry' : 'entries'}</b>. This device has one with <b>${hereCount} ${hereCount === 1 ? 'entry' : 'entries'}</b>. Which one do you want to keep using?</p>
        <button class="primary" id="useAccount">Use my account’s budget</button>
        <p class="hint">This device’s budget stays saved here as a copy; you can switch back in Data &amp; sync.</p>
        <button class="ghost bad-ghost" id="useDevice">Replace it with this device’s budget</button>
        <p class="hint">The ${theirs} ${theirs === 1 ? 'entry' : 'entries'} in your account are deleted and this device’s budget is saved there instead.</p>
      </div>`, { onMount: (wrap) => {
      $('#useAccount', wrap).addEventListener('click', () => finishCloud(client, uid));
      $('#useDevice', wrap).addEventListener('click', () => {
        if (!confirm(`Delete the ${theirs} ${theirs === 1 ? 'entry' : 'entries'} in your Hesab account and save this device's budget there instead? This can't be undone.`)) return;
        uploadThenFinish(client, uid, here, { replace: true });
      });
    } });
    return;
  }
  if (existing && !(hereCount && !own)) { client.budgetId = existing.id; finishCloud(client, uid); return; }
  if (here) { uploadThenFinish(client, uid, here, { replace: false }); return; }
  closeSheet(true);
  setUpBudget((snap) => uploadThenFinish(client, uid, snap, { replace: false }));
}

async function uploadThenFinish(client, uid, snap, { replace }) {
  busySheet(`Saving ${snap.transactions.length ? `${snap.transactions.length} entries` : 'your budget'} to your account…`);
  try {
    const { skipped } = await client.upload(snap, { replace });
    if (skipped) toast(`${skipped} ${skipped === 1 ? 'entry' : 'entries'} without a date or amount were left out.`, 'bad');
  } catch (err) { closeSheet(); toast(err.message, 'bad'); return; }
  finishCloud(client, uid);
}

/** switching: another budget was open, or someone else's is opened: its shopping lists replace the ones here. */
async function finishCloud(client, uid, { switching = false } = {}) {
  busySheet('Loading the budget…');
  let snap;
  try { snap = await client.bootstrap(); } catch (err) { closeSheet(); toast(err.message, 'bad'); return false; }
  closeSheet(true);
  if (switching || !snap.share.mine) leaveLists();
  if (snap.share.mine) returnLists();
  store.set(LS.cloudUser, uid);
  store.set(LS.cloudBudget, snap.share.id);
  store.set(LS.queue, null);
  cloudClient = null;
  if (state.tab === 'settings') state.settingsPage = 'home';
  useMode('cloud', snap);
  state.synced = new Date().toISOString(); store.set(LS.synced, state.synced);
  wireLists();
  autoAdd();
  render();
  watchBudget();
  client.remember().catch(() => {});
  toast(snap.share.mine ? (switching ? 'You’re in your own budget' : 'Your budget is saved in your Hesab account') : `You’re in ${snap.share.owner || 'the shared'}’s budget`);
  if (askedRecently(WANT_SHARE)) { sessionStorage.removeItem(WANT_SHARE); if (snap.share.mine) setTimeout(shareSheet, 500); }
  return true;
}

/** Removes the account's budget from this device (it stays in the account). */
function forgetCloudBudget() {
  stopWatching();
  [LS.cloudUser, LS.cloudBudget, LS.cache, LS.synced, LS.queue, LS.mode].forEach((k) => store.set(k, null));
  cloudClient = null;
  lists.forget();
  state.snapshot = null; state.engine = null; state.synced = null;
  state.tab = 'insights'; state.settingsPage = 'home';
  closeSheet(true);
  render();
}

/** Asked before signing out: what happens to the budget on this device. */
function beforeSignOut({ everywhere = false } = {}) {
  if (!isCloud()) return everywhere ? confirm('Sign out of Hesab on every phone and computer, including this one?') : true;
  const n = pendingCount();
  if (n) return confirm(`${n} change(s) haven't reached your account yet and will be lost if you sign out. Sign out anyway?`);
  return confirm(`Sign out${everywhere ? ' on every device' : ''}? Your budget stays in your Hesab account and is removed from this device.`);
}
function afterSignOut() { if (isCloud()) forgetCloudBudget(); }
function deleteNote() {
  const share = state.snapshot?.share;
  if (isCloud() && share && !share.mine) return `You leave ${share.owner || 'the shared'}’s budget; the entries you added stay in it. A budget of your own in this account is deleted, also for anyone you share it with.`;
  if (isShared()) return `This also deletes the budget you share, for everyone in it (${state.snapshot.transactions.length} entries). Save a backup first if any of you might need it.`;
  return isCloud()
    ? `This also deletes the budget saved in your account (${state.snapshot?.transactions.length || 0} entries) from this device and from Hesab's servers. Save a backup first if you might need it.`
    : '';
}

// ───────────────────────────────────────────── boot

/** Carries on with what Google sign-in was for. On the website this runs after the page comes back. */
function afterGoogle(back) {
  if (back.after === 'app') { if (back.ok && back.picked.includes(pendingJoin()?.id)) confirmedForApp(); else joinSheet('cancelled'); }
  else if (back.ok && back.after === 'join') finishJoin();
  else if (back.after === 'join' && pendingJoin()) { if (back.message) toast(back.message, 'bad'); joinSheet('cancelled'); }
  else if (back.ok && back.after === 'browse') { if (back.picked[0]) connectTo({ id: back.picked[0], name: 'Google Sheet' }); else existingSheetChooser(); }
  else if (back.ok && (back.after === 'create' || back.after === 'pick')) googleConnect(back.after);
  else if (back.ok) refresh();
  else if (!['interaction_required', 'login_required', 'consent_required', 'account_selection_required'].includes(back.error)) {
    toast(back.message || (back.error === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google sign-in did not finish. Try again.'), 'bad');
  }
}

(function boot() {
  // Opened from a "join this budget" invitation link?
  const qp = new URLSearchParams(location.search);
  if (qp.get('join')) {
    store.set(JOIN_KEY, JSON.stringify({ id: qp.get('join').replace(/[^a-zA-Z0-9_-]/g, ''), view: qp.has('view'), app: qp.has('app') && !install.isNativeApp() }));
    history.replaceState(null, '', location.pathname + location.hash);
  }
  g.onNativeSignIn(afterGoogle);
  // Coming back from Google's sign-in page?
  const back = g.handleRedirect();
  // Earlier versions had no mode flag: a saved URL means the Apps Script sheet.
  if (!mode() && store.get(LS.url) && store.get(LS.token)) store.set(LS.mode, 'sheet');
  const m = mode();
  if (m === 'local') { const s = loadLocal(); if (s) setSnapshot(s); else store.set(LS.mode, null); }
  else if (m === 'sheet' || m === 'google' || m === 'cloud') {
    const cached = store.get(LS.cache);
    try { setSnapshot(cached ? JSON.parse(cached) : starterSnapshot()); } catch { setSnapshot(starterSnapshot()); }
  } else if (m === 'demo') setSnapshot(demoSnapshot());

  if (back) {
    if (!state.engine) setSnapshot(isLocal() ? loadLocal() || starterSnapshot() : starterSnapshot());
    render();
    afterGoogle(back);
  } else {
    // Google tokens last an hour; renew quietly once per launch if we've signed in before.
    if (m === 'google' && !g.hasToken() && g.trySilentRefresh('sync')) return;
    render();
    refresh({ quiet: true });
    if (pendingJoin()) joinSheet();
  }
  startAccounts();
  track.ping(mode());
  // The store apps already carry every file, so only the website needs the offline cache.
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !install.isNativeApp()) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

