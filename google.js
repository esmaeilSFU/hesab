// "Sign in with Google" sync: OAuth (redirect flow, works in iPhone Home Screen apps),
// Google Picker to choose a spreadsheet, and direct Sheets API calls from the phone.
// Scope is drive.file: the app can only open sheets the user picks or that it created.
import { ApiError } from './api.js';
import * as native from './native.js';
import { todayISO, parseRepeat, repeatValue } from './engine.js';

// The website and the store app belong to different Google projects, and drive.file is granted per project:
// a sheet made or chosen in one is not open to the other until the person confirms it once (see confirmLink).
export const GOOGLE = {
  clientId: '245754808267-njukruqopk9hqrclcoil0htdtlg559fo.apps.googleusercontent.com',
  apiKey: 'AIzaSyDk0mK8YfxHjVHp7b4B4DxW_wYNJGhYyf8', // restricted to the Picker API on hesab.paragenic.ca and esmaeilsfu.github.io
  appId: '245754808267',
  scope: 'https://www.googleapis.com/auth/drive.file',
  // Fallback for joining a shared budget. Normally the joiner confirms that one sheet on Google's own page
  // (signIn with pick), which needs only drive.file. This wider scope makes Google show extra warnings.
  sheetsScope: 'https://www.googleapis.com/auth/spreadsheets',
};

// The access token is kept only in sessionStorage (this app window, cleared when it closes), never in
// localStorage, so other pages on the same site can't read it. 'exp' in localStorage only remembers that
// this phone signed in before, so a closed-and-reopened app can sign back in silently.
const K = { token: 'hesab.g.token', tokenExp: 'hesab.g.tokenExp', exp: 'hesab.g.exp', state: 'hesab.g.state', sheet: 'hesab.g.sheet', after: 'hesab.g.after', silent: 'hesab.g.silentTried', hint: 'hesab.g.hint', wide: 'hesab.g.wide' };
const ss = {
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch {} },
};
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

export const redirectURI = () => native.publicURL();

// ───────────── auth

export function token() {
  const t = ss.get(K.token), exp = Number(ss.get(K.tokenExp) || 0);
  return t && exp - Date.now() > 60_000 ? t : null;
}
export const signedInBefore = () => !!ls.get(K.exp);
/** In the phone app the sign-in lasts: the phone gives a new token whenever one is needed. */
export const hasToken = () => !!token() || (native.isNative() && signedInBefore() && !blocked);

// ── phone app: tokens come from the phone's Google software instead of a page visit
let blocked = false;  // renewing failed; wait until the person taps "Sign in"
let refused = null;   // a token Google no longer accepts
let asking = null;
let onNative = () => {};
/** fn gets the same answer handleRedirect() gives on the website. */
export const onNativeSignIn = (fn) => { onNative = fn; };

/** The phone keeps tokens itself and doesn't say how old one is, so ask it again after a few minutes. */
function nativeToken() {
  asking ||= (async () => {
    const t = await native.accessToken([GOOGLE.scope]);
    if (!t || t === refused) throw new Error('expired');
    ss.set(K.token, t);
    ss.set(K.tokenExp, String(Date.now() + 6 * 60_000));
    ls.set(K.exp, String(Date.now()));
    return t;
  })().finally(() => { asking = null; });
  return asking;
}

/** A token that works now, or an 'auth' / 'network' error. */
async function freshToken(message = 'Your Google sign-in expired.') {
  const t = token();
  if (t) return t;
  if (!native.isNative() || !hasToken()) throw new ApiError('auth', message);
  try { return await nativeToken(); }
  catch (err) {
    if (native.reason(err) === 'network') throw new ApiError('network', 'Could not reach Google.');
    blocked = true;
    throw new ApiError('auth', message);
  }
}

/** Google refused the current token (401). */
function expired() {
  refused = ss.get(K.token);
  ss.set(K.tokenExp, String(Date.now()));
  throw new ApiError('auth', 'Your Google sign-in expired.');
}

async function nativeSignIn({ after }) {
  blocked = false;
  ss.set(K.tokenExp, null);
  try { await nativeToken(); onNative({ ok: true, after, picked: [] }); }
  catch (err) {
    const why = native.reason(err);
    blocked = signedInBefore() && why !== 'network';
    onNative({ ok: false, after, error: why === 'cancelled' ? 'access_denied' : why, message: native.REASONS[why] });
  }
}

/**
 * Sends the browser to Google. `after` is remembered and returned by handleRedirect().
 * pick: Google also shows its file chooser as part of signing in, limited to `file` when given. Choosing a
 * sheet there lets Hesab open it from then on, even when someone else owns it. It is a full page, not a
 * frame, so it doesn't depend on the cookies iPhone Safari blocks.
 * after 'app': the sheet is chosen for the store app, not for this website (see confirmLink).
 */
export function signIn({ silent = false, after = '', sheets = false, pick = false, file = '' } = {}) {
  if (native.isNative()) { nativeSignIn({ after }); return; }
  const state = crypto.getRandomValues(new Uint32Array(2)).join('-');
  ls.set(K.state, state);
  ls.set(K.after, after);
  const p = authParams({ silent, sheets, pick, file, state, hint: ls.get(K.hint), forApp: after === 'app' });
  if (!p.has('login_hint') && after !== 'app') ls.set(K.hint, null); // another account may be chosen
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
}

/** The query for Google's sign-in page. */
export function authParams({ silent, sheets, pick, file, state, hint, forApp = false }) {
  const p = new URLSearchParams({
    client_id: forApp ? native.CLIENT_ID : GOOGLE.clientId, redirect_uri: redirectURI(), response_type: 'token',
    scope: sheets ? `${GOOGLE.scope} ${GOOGLE.sheetsScope}` : GOOGLE.scope, state,
  });
  if (pick) {
    // Google allows no other scope here, so earlier grants are not merged in.
    p.set('prompt', 'select_account consent');
    p.set('trigger_onepick', 'true');
    p.set('mimetypes', 'application/vnd.google-apps.spreadsheet');
    if (file) p.set('file_ids', file);
    return p;
  }
  p.set('include_granted_scopes', 'true');
  if (silent) p.set('prompt', 'none');
  else if (sheets) p.set('prompt', 'select_account');
  // Same account as last time: no account list, and no mix-up on phones with several accounts.
  if (hint && !sheets) p.set('login_hint', hint);
  return p;
}

/** Call once on load. Returns { ok, after, error, picked } when we just came back from Google, else null. */
export function handleRedirect() {
  if (!location.hash.includes('state=')) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const expected = ls.get(K.state);
  ls.set(K.state, null);
  const after = ls.get(K.after) || '';
  ls.set(K.after, null);
  if (!expected || h.get('state') !== expected) return { ok: false, after, error: 'state' };
  if (h.get('error')) return { ok: false, after, error: h.get('error') };
  const t = h.get('access_token');
  if (!t) return { ok: false, after, error: 'no_token' };
  const picked = (h.get('picked_file_ids') || '').split(',').filter((id) => /^[\w-]+$/.test(id));
  // Chosen for the store app: this token is the app's, so the website's own sign-in stays as it was.
  if (after === 'app') return { ok: true, after, picked };
  const exp = String(Date.now() + Number(h.get('expires_in') || 3600) * 1000);
  ss.set(K.token, t);
  ss.set(K.tokenExp, exp);
  ls.set(K.exp, exp);
  ls.set(K.token, null); // drop a token saved by older versions
  ss.set(K.silent, null);
  return { ok: true, after, picked };
}

/** Remembers which Google account is in use (on this device only), so renewing the sign-in goes straight to it. */
export async function rememberAccount() {
  if (ls.get(K.hint) || !hasToken()) return;
  const email = (await drive('about?fields=user(emailAddress)')).user?.emailAddress;
  if (email) ls.set(K.hint, email);
}

/** Tries a silent sign-in at most once per app launch. Returns true if it navigated away. */
export function trySilentRefresh(after = '') {
  if (native.isNative() || hasToken() || !signedInBefore() || sessionStorage.getItem(K.silent)) return false;
  sessionStorage.setItem(K.silent, '1');
  signIn({ silent: true, after });
  return true;
}

export function signOut() {
  const t = ss.get(K.token) || ls.get(K.token);
  if (t) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST', mode: 'no-cors' }).catch(() => {});
  if (native.isNative()) { native.signOut(); blocked = false; }
  [K.token, K.exp, K.sheet, K.after, K.hint, K.wide].forEach((k) => ls.set(k, null));
  [K.token, K.tokenExp].forEach((k) => ss.set(k, null));
}

// ───────────── sharing (Drive permissions on the budget sheet)

async function drive(path, { method = 'GET', body } = {}) {
  const t = await freshToken();
  let res;
  try {
    res = await fetch('https://www.googleapis.com/drive/v3/' + path, {
      method, headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError('network', navigator.onLine ? 'Could not reach Google.' : 'You are offline.'); }
  if (res.status === 401) expired();
  if (res.status === 204) return {};
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = json.error?.message || '';
    if (res.status === 403) throw new ApiError('access', /owner|permission|insufficient/i.test(m) ? 'Only someone who can edit this sheet can share it.' : m || 'Google refused this change.');
    if (res.status === 400 && /email|user/i.test(m)) throw new ApiError('google', 'Google couldn\'t find an account for that email.');
    throw new ApiError('google', m || `Google returned an error (${res.status}).`);
  }
  return json;
}

/** Whether the signed-in account may change this sheet. */
export async function canEdit(fileId) {
  return (await drive(`files/${fileId}?fields=capabilities(canEdit)&supportsAllDrives=true`)).capabilities?.canEdit !== false;
}

/** People who can open the budget sheet. */
export async function listPeople(fileId) {
  const r = await drive(`files/${fileId}/permissions?fields=${q('permissions(id,type,role,emailAddress,displayName)')}&supportsAllDrives=true`);
  return (r.permissions || []).filter((p) => p.type === 'user' || p.type === 'group').map((p) => ({ id: p.id, role: p.role, email: p.emailAddress || '', name: p.displayName || '' }));
}

// ───────────── budgets joined on another screen
// On iPhone an invitation link opens in Safari, not in the Home Screen app, and the two keep separate
// storage. So a join is also written to a small file in the user's own Drive (created by Hesab, so its
// narrow permission can read it anywhere): the Home Screen app reads it after sign-in and offers the budget.
const JOINED_NAME = 'Hesab · shared budgets.json';

async function findJoinedFile() {
  const qs = new URLSearchParams({ q: `name='${JOINED_NAME}' and trashed=false`, fields: 'files(id)', pageSize: '1' });
  return (await drive(`files?${qs}`)).files?.[0]?.id || null;
}

/** Budgets this Google account joined (from any device). */
export async function readJoined() {
  const id = await findJoinedFile();
  if (!id) return [];
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: 'Bearer ' + await freshToken() } });
    const j = res.ok ? await res.json() : null;
    return Array.isArray(j?.budgets) ? j.budgets.filter((b) => b && /^[\w-]+$/.test(b.id)) : [];
  } catch { return []; }
}

/** Remembers a joined budget in the user's Drive file. */
export async function saveJoined(entry) {
  const list = (await readJoined()).filter((b) => b.id !== entry.id);
  list.unshift({ id: entry.id, name: String(entry.name || 'Shared budget').slice(0, 80), view: !!entry.view, joined: new Date().toISOString() });
  const body = JSON.stringify({ app: 'hesab', budgets: list.slice(0, 20) });
  const id = await findJoinedFile();
  const t = await freshToken();
  if (id) {
    await fetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body });
    return;
  }
  const boundary = 'hesab' + Date.now();
  const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: JOINED_NAME, mimeType: 'application/json', description: 'Budgets shared with you in Hesab. Safe to delete.' })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart });
}

/** The link that opens Hesab and joins this sheet. */
export const joinLink = (fileId, role) => `${native.shareURL()}?join=${encodeURIComponent(fileId)}${role === 'reader' ? '&view=1' : ''}`;

/** Store app: the website page where a sheet the app can't open yet is confirmed for it with Google. */
export const confirmLink = (fileId) => joinLink(fileId) + '&app=1';

// ───────────── chosen sheet

export const chosenSheet = () => { try { return JSON.parse(ls.get(K.sheet)); } catch { return null; } };
export const setChosenSheet = (s) => ls.set(K.sheet, s ? JSON.stringify(s) : null);

// ───────────── Picker

let pickerReady = null;
function loadPicker() {
  if (pickerReady) return pickerReady;
  pickerReady = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://apis.google.com/js/api.js';
    s.onload = () => window.gapi.load('picker', { callback: resolve, onerror: reject });
    s.onerror = () => { pickerReady = null; reject(new Error('Could not load Google Picker.')); };
    document.head.appendChild(s);
  });
  return pickerReady;
}

/** Opens Google's file picker filtered to spreadsheets. Resolves { id, name } or null. */
export async function pickSheet() {
  const t = await freshToken('Sign in with Google first.');
  await loadPicker();
  const g = window.google.picker;
  return new Promise((resolve) => {
    const view = new g.DocsView(g.ViewId.SPREADSHEETS).setMode(g.DocsViewMode.LIST).setIncludeFolders(true);
    const picker = new g.PickerBuilder()
      .addView(view)
      .setOAuthToken(t)
      .setDeveloperKey(GOOGLE.apiKey)
      .setAppId(GOOGLE.appId)
      .setTitle('Choose your Hesab sheet')
      .setSize(Math.min(window.innerWidth - 20, 1051), Math.min(window.innerHeight - 40, 650))
      .setCallback((d) => {
        if (d.action === g.Action.PICKED) resolve({ id: d.docs[0].id, name: d.docs[0].name });
        else if (d.action === g.Action.CANCEL) resolve(null);
      })
      .build();
    picker.setVisible(true);
  });
}

/** Google's Picker runs in a cross-site iframe that needs Google cookies; iPhone/iPad Safari blocks them. */
export const pickerWorks = () => !(/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** Spreadsheets this app can already open (created by Hesab, or chosen once in the Picker on any device). */
export async function listAppSheets() {
  const t = await freshToken('Sign in with Google first.');
  const qs = new URLSearchParams({
    q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
    fields: 'files(id,name,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '25',
  });
  let res;
  try { res = await fetch('https://www.googleapis.com/drive/v3/files?' + qs, { headers: { Authorization: 'Bearer ' + t } }); }
  catch { throw new ApiError('network', navigator.onLine ? 'Could not reach Google.' : 'You are offline.'); }
  if (res.status === 401) expired();
  if (!res.ok) throw new ApiError('google', `Google returned an error (${res.status}).`);
  return ((await res.json()).files || []).map((f) => ({ id: f.id, name: f.name, modified: f.modifiedTime }));
}

/** Finds the budget in an invitation link, a Google Sheets link, or a whole message containing one. */
export function parseInvite(s) {
  const raw = String(s || '');
  const join = (raw.match(/[?&]join=([\w-]+)/) || [])[1];
  const id = join || sheetIdFromLink(raw);
  return id ? { id, view: !!join && /[?&]view=1/.test(raw) } : null;
}

/** Accepts a full Google Sheets link or a bare spreadsheet id. */
export function sheetIdFromLink(s) {
  const m = String(s || '').trim().match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/) || String(s || '').trim().match(/^([a-zA-Z0-9_-]{30,})$/);
  return m ? m[1] : null;
}

// ───────────── Sheets API

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets/';
const LEDGER_HEAD = ['Timestamp', 'Date', 'Amount', 'Type', 'Expense Type', 'Category', 'Note'];
const LISTS_HEAD = ['Kind', 'Id', 'Parent', 'Text', 'Done', 'Order', 'Updated', 'Deleted', 'Note: edited by the Hesab app'];

async function call(path, { method = 'GET', body } = {}) {
  const t = await freshToken();
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('network', navigator.onLine ? 'Could not reach Google.' : 'You are offline.');
  }
  if (res.status === 401) expired();
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 403 || res.status === 404) throw new ApiError('access', 'Hesab can\'t open this sheet anymore. Choose it again in Settings.');
    throw new ApiError('google', json.error?.message || `Google returned an error (${res.status}).`);
  }
  return json;
}

// Google stores dates as days since 1899-12-30.
const EPOCH = Date.UTC(1899, 11, 30);
const serialToISO = (n) => new Date(EPOCH + Math.round(Number(n)) * 86400000).toISOString().slice(0, 10);
const serialToMs = (n) => EPOCH + Number(n) * 86400000; // local wall time, treated as UTC
// Dates are written as raw serial numbers so the sheet's own date format applies (same as Form entries).
const dateSerial = (iso) => { const [y, m, d] = iso.split('-').map(Number); return (Date.UTC(y, m - 1, d) - EPOCH) / 86400000; };
const nowSerial = (d = new Date()) => (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) - EPOCH) / 86400000;
const q = (s) => encodeURIComponent(s);

/** Client with the same shape as the Apps Script Api: bootstrap / add / update / remove / setBudget. */
export class SheetsClient {
  constructor(sheet) { this.id = sheet.id; this.name = sheet.name; this.meta = null; }

  async #meta(fresh = false) {
    if (this.meta && !fresh) return this.meta;
    const m = await call(`${this.id}?fields=properties(title,timeZone),sheets(properties(sheetId,title))`);
    const tabs = Object.fromEntries(m.sheets.map((s) => [s.properties.title, s.properties.sheetId]));
    for (const need of ['Ledger', 'Categories', 'Budget']) {
      if (!(need in tabs)) throw new ApiError('format', `"${m.properties.title}" has no ${need} tab, so it isn't a Hesab sheet. Choose another sheet or create a new one.`);
    }
    this.meta = { title: m.properties.title, tz: m.properties.timeZone, tabs, template: '_hesab' in tabs };
    return this.meta;
  }

  async bootstrap() {
    const meta = await this.#meta();
    const ranges = ['Ledger!A2:G', 'Categories!A2:C', 'Budget!A2:D'];
    const hasYear = 'Weekly_Control' in meta.tabs, hasBlock = '4Week_Report' in meta.tabs;
    if (hasYear) ranges.push('Weekly_Control!B1');
    if (hasBlock) ranges.push('4Week_Report!D2');
    const r = await call(`${this.id}/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER&${ranges.map((x) => 'ranges=' + q(x)).join('&')}`);
    const v = (i) => r.valueRanges[i]?.values || [];

    const categories = v(1).map((row, i) => ({ name: String(row[0] ?? '').trim(), type: String(row[1] ?? '').trim(), expenseType: String(row[2] ?? '').trim(), order: i + 1 }))
      .filter((c) => c.name);
    const meta2 = Object.fromEntries(categories.map((c) => [c.name, c]));
    const budget = v(2).map((row) => ({ category: String(row[0] ?? '').trim(), weeklyTarget: Number(row[1]) || 0, monthlyPlan: Number(row[2]) || 0, repeat: repeatValue(parseRepeat(row[3])) }))
      .filter((b) => b.category && b.category.toLowerCase() !== 'total');

    const transactions = [], seen = new Set();
    v(0).forEach((row, i) => {
      const [ts, date, amount, type, expType, cat, note] = row;
      if ((ts === '' || ts == null) && (amount === '' || amount == null)) return;
      const category = String(cat ?? '').trim();
      const m = meta2[category] || {};
      const tsNum = typeof ts === 'number' ? ts : null;
      // Two rows can share a timestamp (copied rows, form imports); the row number keeps their ids apart.
      let id = tsNum != null ? 's' + tsNum : 'row-' + (i + 2);
      if (seen.has(id)) id += '#' + (i + 2);
      seen.add(id);
      transactions.push({
        row: i + 2,
        id,
        timestamp: tsNum != null ? new Date(serialToMs(tsNum)).toISOString() : null,
        date: typeof date === 'number' ? serialToISO(date) : tsNum != null ? serialToISO(Math.floor(tsNum)) : todayISO(),
        amount: Number(amount) || 0,
        type: String(type || m.type || '').trim(),
        expenseType: String(expType || m.expenseType || '').trim(),
        category,
        note: String(note ?? ''),
      });
    });

    const thisYear = Number(todayISO().slice(0, 4));
    return {
      year: hasYear ? Number(v(3)[0]?.[0]) || thisYear : thisYear,
      weeksPerBlock: hasBlock ? Number(v(hasYear ? 4 : 3)[0]?.[0]) || 4 : 4,
      timeZone: meta.tz,
      categories, budget, transactions,
      sheet: { id: this.id, title: meta.title, template: meta.template },
    };
  }

  #row(entry, cats, ts) {
    const c = cats.find((x) => x.name === entry.category) || {};
    return [ts, dateSerial(entry.date), entry.amount, c.type || 'Expense', c.expenseType || '', entry.category, entry.note || ''];
  }

  async #categories() {
    const r = await call(`${this.id}/values/${q('Categories!A2:C')}?valueRenderOption=UNFORMATTED_VALUE`);
    return (r.values || []).map((row) => ({ name: String(row[0] ?? '').trim(), type: String(row[1] ?? '').trim(), expenseType: String(row[2] ?? '').trim() }));
  }

  async add(entry) {
    await this.#meta();
    const values = [this.#row(entry, await this.#categories(), nowSerial())];
    const r = await call(`${this.id}/values/${q('Ledger!A:G')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS&includeValuesInResponse=true&responseValueRenderOption=UNFORMATTED_VALUE`, { method: 'POST', body: { values } });
    const range = r.updates?.updatedRange || '';
    const row = Number((range.match(/!A(\d+)/) || [])[1]) || -1;
    const tsVal = r.updates?.updatedData?.values?.[0]?.[0];
    const c = values[0];
    return { row, id: typeof tsVal === 'number' ? 's' + tsVal : 'row-' + row, timestamp: new Date().toISOString(),
      date: entry.date, amount: entry.amount, type: c[3], expenseType: c[4], category: entry.category, note: entry.note || '' };
  }

  /** Writes many entries at once, for a budget that moves into a new sheet: Google limits requests per minute. */
  async addMany(entries) {
    if (!entries.length) return;
    await this.#meta();
    const cats = await this.#categories(), now = nowSerial();
    // Ids come from the timestamps, so every row gets its own second.
    const values = entries.map((e, i) => this.#row(e, cats, now - (entries.length - 1 - i) / 86400));
    await call(`${this.id}/values/${q('Ledger!A:G')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: { values } });
  }

  /** Finds the Ledger row that still holds an entry. Rows move when others are added or deleted, and
   *  some rows have no timestamp, so the entry's own values (date, amount, category, note) confirm it. */
  async #resolveRow(tx) {
    const r = await call(`${this.id}/values/${q('Ledger!A2:G')}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
    const rows = r.values || [];
    const stamp = String(tx.id).startsWith('s') ? String(tx.id).split('#')[0] : null;
    const iso = (d) => (typeof d === 'number' ? serialToISO(Math.floor(d)) : String(d ?? ''));
    const holds = (row) => !!row
      && Math.abs((Number(row[2]) || 0) - tx.amount) < 0.005
      && String(row[5] ?? '').trim() === tx.category
      && (stamp ? typeof row[0] === 'number' && 's' + row[0] === stamp : true);
    const exact = (row) => holds(row) && (row[1] === '' || row[1] == null || iso(row[1]) === tx.date) && String(row[6] ?? '') === String(tx.note ?? '');
    if (tx.row >= 2 && holds(rows[tx.row - 2])) return tx.row;
    let best = -1;
    for (const test of [exact, holds]) {
      rows.forEach((row, i) => { if (test(row) && (best < 0 || Math.abs(i + 2 - tx.row) < Math.abs(best - tx.row))) best = i + 2; });
      if (best > 0) return best;
    }
    throw new ApiError('stale', 'This entry was changed or removed in the sheet. Pull down to refresh, then try again.');
  }

  async update(tx, entry) {
    await this.#meta();
    const row = await this.#resolveRow(tx);
    const c = this.#row(entry, await this.#categories(), null);
    await call(`${this.id}/values/${q(`Ledger!B${row}:G${row}`)}?valueInputOption=RAW`, { method: 'PUT', body: { values: [c.slice(1)] } });
    return { ...tx, row, date: entry.date, amount: entry.amount, type: c[3], expenseType: c[4], category: entry.category, note: entry.note || '' };
  }

  async remove(tx) {
    const meta = await this.#meta();
    const row = await this.#resolveRow(tx);
    await call(`${this.id}:batchUpdate`, { method: 'POST', body: { requests: [{ deleteDimension: { range: { sheetId: meta.tabs.Ledger, dimension: 'ROWS', startIndex: row - 1, endIndex: row } } }] } });
    return { deleted: true };
  }

  /** Writes one Budget cell for a category: column B (weekly target) or C (monthly plan). */
  async #budgetCell(category, col, value) {
    const r = await call(`${this.id}/values/${q('Budget!A1:A')}?valueRenderOption=UNFORMATTED_VALUE`);
    const rows = r.values || [];
    const i = rows.findIndex((x) => String(x[0] ?? '').trim() === category);
    if (i < 1) {
      const meta = await this.#meta();
      if (!meta.template) throw new ApiError('not_found', `"${category}" is not in the Budget tab of your sheet.`);
      const row = rows.length + 1;
      await call(`${this.id}/values/${q(`Budget!A${row}:D${row}`)}?valueInputOption=RAW`, { method: 'PUT', body: { values: [[category, ...['B', 'C', 'D'].map((c) => (c === col ? value : ''))]] } });
      return;
    }
    await call(`${this.id}/values/${q(`Budget!${col}${i + 1}`)}?valueInputOption=RAW`, { method: 'PUT', body: { values: [[value]] } });
  }
  setBudget(category, weeklyTarget) { return this.#budgetCell(category, 'B', weeklyTarget); }
  setPlan(category, monthlyPlan) { return this.#budgetCell(category, 'C', monthlyPlan); }
  /** Column D: the day of the month a bill or income is added by itself (blank = off). */
  setRepeat(category, value) { return this.#budgetCell(category, 'D', value || ''); }

  // ───── shopping lists, kept in a "Lists" tab so everyone on the budget sees them

  /** Rows of the Lists tab (no tab yet = no rows). */
  async readLists() {
    const meta = await this.#meta(true);
    if (!('Lists' in meta.tabs)) return [];
    const r = await call(`${this.id}/values/${q('Lists!A2:I')}?valueRenderOption=UNFORMATTED_VALUE`);
    return r.values || [];
  }

  /** Replaces the Lists tab with these rows, creating the tab the first time. */
  async writeLists(rows) {
    const meta = await this.#meta(true);
    if (!('Lists' in meta.tabs)) {
      await call(`${this.id}:batchUpdate`, { method: 'POST', body: { requests: [{ addSheet: { properties: { title: 'Lists', gridProperties: { rowCount: 1000, columnCount: 9, frozenRowCount: 1 } } } }] } });
      this.meta = null;
      await call(`${this.id}/values/${q('Lists!A1:I1')}?valueInputOption=RAW`, { method: 'PUT', body: { values: [LISTS_HEAD] } });
    }
    await call(`${this.id}/values:batchClear`, { method: 'POST', body: { ranges: ['Lists!A2:I'] } });
    if (rows.length) await call(`${this.id}/values/${q(`Lists!A2:I${rows.length + 1}`)}?valueInputOption=RAW`, { method: 'PUT', body: { values: rows } });
  }

  /** Only for sheets Hesab created: rewrites Categories and Budget, and renames categories in the Ledger. */
  async saveCategories(snapshot, renames = {}) {
    const meta = await this.#meta();
    if (!meta.template) throw new ApiError('format', 'Categories of this sheet are edited in the sheet itself.');
    const cats = [...snapshot.categories].sort((a, b) => a.order - b.order);
    const isVar = (c) => c.type === 'Expense' && c.expenseType === 'Variable';
    const budget = cats.map((c) => {
      const b = snapshot.budget.find((x) => x.category === c.name) || {};
      return [c.name, isVar(c) ? b.weeklyTarget || 0 : '', !isVar(c) && b.monthlyPlan ? b.monthlyPlan : '', !isVar(c) && b.repeat ? b.repeat : ''];
    }).filter((r) => r[1] !== '' || r[2] !== '' || r[3] !== '');
    const data = [
      { range: 'Categories!A2:C', values: cats.map((c) => [c.name, c.type, c.expenseType]) },
      { range: 'Budget!A2:D', values: budget },
      { range: 'Budget!D1', values: [['Repeats']] },
    ];
    // Keep every Ledger row in step: renamed categories get the new name, and rows whose stored
    // Type / Expense Type no longer match their category (its kind was changed) are corrected.
    const byName = Object.fromEntries(cats.map((c) => [c.name, c]));
    const ledger = (await call(`${this.id}/values/${q('Ledger!D2:F')}`)).values || [];
    ledger.forEach((r, i) => {
      const was = String(r[2] ?? '').trim();
      const name = renames[was] || was;
      const c = byName[name];
      if (!was) return;
      if (name !== was) data.push({ range: `Ledger!F${i + 2}`, values: [[name]] });
      const stored = [String(r[0] ?? '').trim(), String(r[1] ?? '').trim()];
      // Blank Type cells are filled by the sheet from the Categories tab, so only stored values need fixing.
      if (c && (stored[0] || stored[1]) && (stored[0] !== c.type || stored[1] !== c.expenseType)) {
        data.push({ range: `Ledger!D${i + 2}:E${i + 2}`, values: [[c.type, c.expenseType]] });
      }
    });
    await call(`${this.id}/values:batchClear`, { method: 'POST', body: { ranges: ['Categories!A2:C', 'Budget!A2:D'] } });
    await call(`${this.id}/values:batchUpdate`, { method: 'POST', body: { valueInputOption: 'RAW', data } });
  }
}

/** Creates a fresh Hesab spreadsheet in the user's Drive from a starter snapshot. */
export async function createSheet(starter) {
  const cats = [...starter.categories].sort((a, b) => a.order - b.order);
  const head = (cells) => ({ values: cells.map((v) => ({ userEnteredValue: { stringValue: v }, userEnteredFormat: { textFormat: { bold: true } } })) });
  const rows = (arr) => arr.map((r) => ({ values: r.map((v) => (typeof v === 'number' ? { userEnteredValue: { numberValue: v } } : { userEnteredValue: { stringValue: String(v) } })) }));
  const body = {
    properties: { title: 'Hesab' },
    sheets: [
      { properties: { sheetId: 1, title: 'Ledger', gridProperties: { frozenRowCount: 1 } }, data: [{ rowData: [head(LEDGER_HEAD)] }] },
      { properties: { sheetId: 2, title: 'Categories', gridProperties: { frozenRowCount: 1 } }, data: [{ rowData: [head(['Category', 'Type', 'Expense Type']), ...rows(cats.map((c) => [c.name, c.type, c.expenseType]))] }] },
      { properties: { sheetId: 3, title: 'Budget', gridProperties: { frozenRowCount: 1 } }, data: [{ rowData: [head(['Category', 'Weekly Target', 'Planned Amount', 'Repeats']), ...rows(starter.budget.map((b) => [b.category, b.weeklyTarget || '', b.monthlyPlan || '', b.repeat || '']))] }] },
      { properties: { sheetId: 4, title: '_hesab', hidden: true }, data: [{ rowData: rows([['Created by Hesab', native.SITE], ['Do not rename the Ledger, Categories or Budget tabs.', '']]) }] },
    ],
  };
  const t = await freshToken('Sign in with Google first.');
  const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError('google', json.error?.message || 'Could not create the sheet.');
  // Date-friendly formats for the Ledger.
  await call(`${json.spreadsheetId}:batchUpdate`, { method: 'POST', body: { requests: [
    { repeatCell: { range: { sheetId: 1, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId: 1, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId: 1, startRowIndex: 1, startColumnIndex: 2, endColumnIndex: 3 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '$#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } },
  ] } }).catch(() => {});
  return { id: json.spreadsheetId, name: json.properties?.title || 'Hesab' };
}
