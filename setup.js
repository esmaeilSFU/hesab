// First-time setup: four short pages of questions, then a summary. The answers become the person's own
// categories, bills, income and weekly targets. The top half is plain math (tested); the rest is the screens.
import { todayISO, addDays, parseISO, repeatValue, ordinal } from './engine.js';
import { money, esc, catStyle } from './format.js';
import { icon } from './icons.js';

const WEEKS_PER_MONTH = 52 / 12;
const round2 = (n) => Math.round(n * 100) / 100;

/** A typed amount as a number: accepts "$1,200", spaces, and Persian or Arabic digits. */
export function num(v) {
  const s = String(v ?? '')
    .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6F0).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)
    .replace(/٫/g, '.').replace(/[$,\s٬]/g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.min(round2(n), 9_999_999) : 0;
}

export const emptyAnswers = () => ({
  people: '1', kids: 'no', home: 'rent', travel: 'car',
  pay: { amount: '', every: 'w2', date: '', day: '', day1: '15', day2: '28' },
  other: '', savings: { amount: '', day: '' },
  bills: {}, spend: {}, moreBills: [], moreSpend: [],
});

const drives = (a) => a.travel === 'car' || a.travel === 'both';

/** The bills worth asking about, given the first page. */
export function billNames(a) {
  return [
    a.home === 'rent' && 'Rent', a.home === 'own' && 'Mortgage', a.home === 'own' && 'Property Tax',
    'Utilities', 'Internet', 'Phone', drives(a) && 'Car Payment', 'Insurance', 'Subscriptions',
    a.kids === 'yes' && 'Childcare', 'Debt Payments',
  ].filter(Boolean);
}

// Starting points per week by household size (1, 2, 3-4, 5+). They are only suggestions to edit.
const sizeIndex = (a) => ({ 1: 0, 2: 1, 4: 2, 5: 3 }[a.people] ?? 0);
function baseSpending(a) {
  const n = sizeIndex(a);
  return [
    ['Grocery', [100, 170, 260, 330][n]],
    ['Food & Cafe', [50, 80, 110, 130][n]],
    drives(a) && ['Gas', a.travel === 'both' ? 30 : 45],
    a.travel !== 'car' && ['Transportation', a.travel === 'transit' ? 30 : a.travel === 'both' ? 15 : 10],
    a.kids === 'yes' && ['Kids', 40],
    ['Personal', [40, 70, 90, 110][n]],
    ['Entertainment', [30, 50, 65, 75][n]],
    ['Home & Household', [25, 35, 50, 60][n]],
    ['Gifts', [15, 25, 25, 30][n]],
    ['Other', [30, 40, 50, 60][n]],
  ].filter(Boolean);
}

const payMonthly = (p) => num(p.amount) * ({ w1: WEEKS_PER_MONTH, w2: WEEKS_PER_MONTH / 2, half: 2 }[p.every] || 1);
export const monthlyIncome = (a) => payMonthly(a.pay) + num(a.other);
const monthlyBills = (a) => billNames(a).reduce((s, n) => s + num(a.bills[n]?.amount), 0) + a.moreBills.reduce((s, b) => s + num(b.amount), 0);

/** Weekly suggestions, scaled down when needed to fit what is left after bills and savings. */
export function suggestSpending(a) {
  const base = baseSpending(a);
  const total = base.reduce((s, [, v]) => s + v, 0);
  const room = (monthlyIncome(a) - monthlyBills(a) - num(a.savings.amount)) / WEEKS_PER_MONTH;
  if (!monthlyIncome(a) || room >= total) return Object.fromEntries(base);
  const k = Math.max(0.4, room / total); // never suggest unrealistically little; the page says when it doesn't fit
  return Object.fromEntries(base.map(([n, v]) => [n, Math.max(5, Math.floor((v * k) / 5) * 5)]));
}

/** Weekly amounts as they stand: what the person typed, or the suggestion. */
export function spending(a) {
  return Object.fromEntries(Object.entries(suggestSpending(a)).map(([n, v]) => [n, a.spend[n] == null ? v : num(a.spend[n])]));
}

/** Totals for the live summary: per month, plus what is spent and left per week. */
export function totals(a) {
  const weekly = Object.values(spending(a)).reduce((s, v) => s + v, 0) + a.moreSpend.reduce((s, x) => s + num(x.amount), 0);
  const income = monthlyIncome(a), bills = monthlyBills(a), savings = num(a.savings.amount);
  const spend = weekly * WEEKS_PER_MONTH;
  const left = income - bills - savings - spend;
  return { income, bills, savings, weekly, spend, left, leftWeekly: left / WEEKS_PER_MONTH };
}

/** Turns the answers into a budget in the app's own format. */
export function buildSnapshot(a, today = todayISO()) {
  const categories = [], budget = [], used = new Set();
  const since = today.slice(0, 7);
  const monthly = (day) => (Number(day) >= 1 && Number(day) <= 28 ? repeatValue({ kind: 'month', day: Number(day), since }) : '');
  const add = (name, kind, { weekly = 0, plan = 0, repeat = '' } = {}) => {
    const base = String(name).trim().slice(0, 40);
    if (!base) return;
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`;
    used.add(n.toLowerCase());
    categories.push({
      name: n, type: kind === 'income' ? 'Income' : 'Expense',
      expenseType: { fixed: 'Fixed', invest: 'Invest', variable: 'Variable' }[kind] || '', order: categories.length + 1,
    });
    if (kind === 'variable' || plan) budget.push({ category: n, weeklyTarget: round2(weekly), monthlyPlan: round2(plan), repeat });
  };

  let anyBill = false;
  for (const n of billNames(a)) {
    const plan = num(a.bills[n]?.amount);
    if (plan) { anyBill = true; add(n, 'fixed', { plan, repeat: monthly(a.bills[n].day) }); }
  }
  for (const b of a.moreBills) if (num(b.amount) && b.name?.trim()) { anyBill = true; add(b.name, 'fixed', { plan: num(b.amount), repeat: monthly(b.day) }); }
  // Nothing filled in: keep the usual bills as empty categories, ready for later.
  if (!anyBill) for (const n of billNames(a)) add(n, 'fixed');

  add('Savings', 'invest', { plan: num(a.savings.amount), repeat: monthly(a.savings.day) });

  for (const [n, weekly] of Object.entries(spending(a))) if (weekly || n === 'Other') add(n, 'variable', { weekly });
  for (const x of a.moreSpend) if (x.name?.trim()) add(x.name, 'variable', { weekly: num(x.amount) });

  const p = a.pay, amount = num(p.amount);
  if (p.every === 'half' && amount) {
    add('Salary (1st pay)', 'income', { plan: amount, repeat: monthly(p.day1) });
    add('Salary (2nd pay)', 'income', { plan: amount, repeat: monthly(p.day2) });
  } else if ((p.every === 'w1' || p.every === 'w2') && amount && /^\d{4}-\d{2}-\d{2}$/.test(p.date)) {
    const every = p.every === 'w1' ? 1 : 2;
    let from = p.date;
    // A payday already gone by: use the next one, so no past pay is recorded by itself.
    const gap = Math.round((parseISO(today) - parseISO(from)) / 86400000);
    if (gap > 0) from = addDays(from, Math.ceil(gap / (every * 7)) * every * 7);
    add('Salary', 'income', { plan: amount, repeat: repeatValue({ kind: 'weeks', every, from }) });
  } else {
    // No payday given: plan the monthly equivalent.
    const repeat = !amount ? '' : p.every === 'month' ? monthly(p.day) : p.every === 'varies' ? repeatValue({ kind: 'none', varies: true, since }) : '';
    add('Salary', 'income', { plan: payMonthly(p), repeat });
  }
  add('Other Income', 'income', { plan: num(a.other) });

  return { year: Number(today.slice(0, 4)), weeksPerBlock: 4, categories, budget, transactions: [] };
}

// ───────────── draft: a reload or a phone call in the middle doesn't lose the answers

const KEY = 'hesab.setup', KEEP = 7 * 86400000;
export function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (!d || Date.now() - d.at > KEEP) return null;
    const e = emptyAnswers();
    return {
      step: Math.min(STEPS.length - 1, Math.max(0, Number(d.step) || 0)),
      a: { ...e, ...d.a, pay: { ...e.pay, ...d.a.pay }, savings: { ...e.savings, ...d.a.savings } },
    };
  } catch { return null; }
}
const saveDraft = (step, a) => { try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), step, a })); } catch {} };
export const clearDraft = () => { try { localStorage.removeItem(KEY); } catch {} };

// ───────────── building blocks for the pages

const cash = (v) => money(Math.round(v), { cents: false });
const catIcon = (name) => {
  const st = catStyle(name);
  return `<span class="cat-ic" style="--c:${st.color};width:36px;height:36px">${icon(st.icon, 18)}</span>`;
};

// Fields are tied to the answers by path, e.g. "pay.amount" or "moreBills.0.name".
const read = (o, path) => path.split('.').reduce((x, k) => x?.[k], o);
function write(o, path, v) {
  const keys = path.split('.'), last = keys.pop();
  let x = o;
  for (const k of keys) x = x[k] ??= {};
  x[last] = v;
}

const choices = (a, path, label, options) => `<fieldset class="su-q"><legend>${label}</legend><div class="su-choices">${options
  .map(([v, t]) => `<button type="button" data-set="${path}" data-v="${v}" aria-pressed="${read(a, path) === v}">${t}</button>`).join('')}</div></fieldset>`;

const amountInput = (path, value, label) => `<span class="su-money"><i aria-hidden="true">$</i><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="next" maxlength="12" placeholder="0" data-in="${esc(path)}" value="${esc(value ?? '')}" aria-label="${esc(label)}"></span>`;

const daySelect = (path, value, label, { optional = true } = {}) => `<select data-in="${esc(path)}" aria-label="${esc(label)}">${optional ? '<option value="">No set date</option>' : ''}${Array.from({ length: 28 }, (_, i) => i + 1)
  .map((d) => `<option value="${d}" ${String(value) === String(d) ? 'selected' : ''}>${d === 28 ? '28th or later' : ordinal(d)}</option>`).join('')}</select>`;

const billRow = (head, path, day, label) => `<div class="su-item"><div class="su-row">${head}</div>
  <div class="su-row su-due" data-when="${esc(path)}.amount"><span>Due</span>${daySelect(`${path}.day`, day, `${label} due day`)}</div></div>`;

const customRow = (list, i, x, per) => `<button type="button" class="su-x" data-del="${list}" data-i="${i}" aria-label="Remove ${esc(x.name || 'this row')}">${icon('close', 16, 2.2)}</button>
  <input type="text" class="su-name" data-in="${list}.${i}.name" value="${esc(x.name)}" placeholder="Name" aria-label="Name" maxlength="40" autocomplete="off">${amountInput(`${list}.${i}.amount`, x.amount, `Amount ${per}`)}`;

const addButton = (a, list, text) => (a[list].length < 8 ? `<button type="button" class="su-add" data-add="${list}">${icon('plus', 18)}${text}</button>` : '');

function verdict(t) {
  if (!t.income) return 'Add your income to see how much is left over.';
  if (t.left < -0.5) return `This plan is <b>${cash(-t.left)} a month over</b> your income. Lower some weekly amounts or savings to balance it.`;
  if (t.left < 1) return 'Every dollar has a place: your plan matches your income.';
  return `<b>${cash(t.left)} a month</b> is left over for surprises or extra savings.`;
}

// ───────────── the pages

function aboutPage(a) {
  return [
    choices(a, 'people', 'How many people does this budget cover?', [['1', 'Just me'], ['2', '2'], ['4', '3 or 4'], ['5', '5 or more']]),
    choices(a, 'kids', 'Any children at home?', [['no', 'No'], ['yes', 'Yes']]),
    choices(a, 'home', 'Your home', [['rent', 'I rent'], ['own', 'I own'], ['none', 'No housing cost']]),
    choices(a, 'travel', 'How do you get around?', [['car', 'Car'], ['transit', 'Transit'], ['both', 'Both'], ['none', 'Neither']]),
  ].join('');
}

function incomePage(a) {
  const p = a.pay;
  const label = p.every === 'month' ? 'Pay each month' : p.every === 'varies' ? 'In a usual month' : 'Each paycheque';
  let when = '';
  if (p.every === 'w1' || p.every === 'w2') when = `<label class="su-row"><span>Next payday<small>Optional</small></span><input type="date" data-in="pay.date" value="${esc(p.date)}" aria-label="Next payday"></label>`;
  if (p.every === 'half') {
    when = `<div class="su-row"><span>First payday</span>${daySelect('pay.day1', p.day1, 'First payday of the month', { optional: false })}</div>
      <div class="su-row"><span>Second payday</span>${daySelect('pay.day2', p.day2, 'Second payday of the month', { optional: false })}</div>`;
  }
  if (p.every === 'month') when = `<div class="su-row"><span>Payday</span>${daySelect('pay.day', p.day, 'Payday')}</div>`;
  return `${choices(a, 'pay.every', 'How often are you paid?', [['w1', 'Every week'], ['w2', 'Every 2 weeks'], ['half', 'Twice a month'], ['month', 'Monthly'], ['varies', 'It varies']])}
    <div class="card su-list">
      <div class="su-row"><span>${label}</span>${amountInput('pay.amount', p.amount, label)}</div>${when}
      <div class="su-row"><span>Other income<small>Per month, optional</small></span>${amountInput('other', a.other, 'Other income per month')}</div>
    </div>
    ${p.every === 'varies' ? '' : '<p class="hint">With a payday, Hesab records your pay by itself on that day.</p>'}
    <h2 class="su-sub">How much do you want to save each month?</h2>
    <div class="su-choices" id="suPct">${[0, 5, 10, 15, 20].map((x) => `<button type="button" data-pct="${x}" aria-pressed="false">${x ? x + '%' : 'None'}</button>`).join('')}</div>
    <div class="card su-list">
      <div class="su-row"><span>Savings<small>Investments, emergency fund, a goal</small></span>${amountInput('savings.amount', a.savings.amount, 'Savings per month')}</div>
      <div class="su-row" data-when="savings.amount"><span>Set aside on</span>${daySelect('savings.day', a.savings.day, 'Day savings are set aside')}</div>
    </div>`;
}

function billsPage(a) {
  return `<div class="card su-list">
      ${billNames(a).map((n) => billRow(`${catIcon(n)}<span>${esc(n)}</span>${amountInput(`bills.${n}.amount`, a.bills[n]?.amount, `${n} per month`)}`, `bills.${n}`, a.bills[n]?.day, n)).join('')}
      ${a.moreBills.map((b, i) => billRow(customRow('moreBills', i, b, 'per month'), `moreBills.${i}`, b.day, 'Bill')).join('')}
    </div>${addButton(a, 'moreBills', 'Add another bill')}
    <p class="hint">Bills with a due day are recorded for you on that day. Any already due this month are added right away.</p>`;
}

function spendingPage(a) {
  const bump = (n, by) => `<button type="button" data-bump="${by}" data-name="${esc(n)}" aria-label="${esc(n)}: $5 ${by > 0 ? 'more' : 'less'}">${by > 0 ? '+' : '−'}</button>`;
  return `<div class="card su-list">
      ${Object.entries(spending(a)).map(([n, v]) => `<div class="su-row">${catIcon(n)}<span>${esc(n)}</span><span class="su-step">${bump(n, -5)}${amountInput(`spend.${n}`, a.spend[n] ?? v, `${n} per week`)}${bump(n, 5)}</span></div>`).join('')}
      ${a.moreSpend.map((x, i) => `<div class="su-row">${customRow('moreSpend', i, x, 'per week')}</div>`).join('')}
    </div>${addButton(a, 'moreSpend', 'Add another category')}`;
}

function summaryPage(a) {
  const t = totals(a), whole = Math.max(t.income, t.bills + t.savings + t.spend, 1);
  const part = (v, color) => (v > 0 ? `<i style="width:${((100 * v) / whole).toFixed(1)}%;background:${color}"></i>` : '');
  const row = (label, v, step, color, note = '') => `<button type="button" class="su-row su-sum" data-go="${step}"><i class="su-dot" style="background:${color}"></i><span>${label}${note ? `<small>${note}</small>` : ''}</span><b>${cash(v)}</b><em>Edit</em></button>`;
  return `<div class="card su-hero"><small>To spend each week</small><strong>${cash(t.weekly)}</strong>
      <div class="su-bar" aria-hidden="true">${part(t.bills, 'var(--fixed)')}${part(t.savings, 'var(--good)')}${part(t.spend, 'var(--brand)')}</div></div>
    <p class="su-note ${t.income && t.left < -0.5 ? 'bad' : ''}">${verdict(t)}</p>
    <h2 class="su-sub">Per month</h2>
    <div class="card su-list">${row('Income', t.income, 1, 'var(--text)')}${row('Bills', t.bills, 2, 'var(--fixed)')}${row('Savings', t.savings, 1, 'var(--good)')}${row('Spending', t.spend, 3, 'var(--brand)', `${cash(t.weekly)} a week`)}</div>`;
}

const STEPS = [
  { title: 'First, a little about you', lead: 'This decides which bills and spending we ask about.', body: aboutPage },
  { title: 'What comes in?', lead: 'Use take-home pay: what reaches your bank account after tax.', body: incomePage },
  { title: 'Your monthly bills', lead: 'Fill in the ones you have and leave the rest empty.', body: billsPage },
  { title: 'Your weekly spending', lead: 'These are starting points based on your answers. Change any of them to fit you.', body: spendingPage },
  { title: 'Your budget', lead: 'Check it over. You can change everything later in Settings.', body: summaryPage, next: 'Create my budget' },
];

/** The running total shown above the button on the pages with amounts. */
function tally(step, a) {
  const t = totals(a);
  if (step === 1) return t.income ? `About <b>${cash(t.income)}</b> a month coming in` : '';
  if (step === 2) return t.bills ? `Bills: <b>${cash(t.bills)}</b> a month${t.income ? ` · <b>${cash(t.income - t.bills - t.savings)}</b> left` : ''}` : '';
  if (step !== 3) return '';
  if (!t.income) return `<b>${cash(t.weekly)}</b> a week`;
  return `<b>${cash(t.weekly)}</b> a week · ${t.left < -0.5 ? `<b class="neg">${cash(-t.leftWeekly)} over</b>` : `<b class="pos">${cash(Math.max(0, t.leftWeekly))} left</b>`}`;
}

/**
 * Shows the setup over the whole screen.
 * onDone(snapshot) gets the finished budget; onSkip() means "use the standard one"; closing it does nothing.
 */
export function openSetup({ onDone, onSkip }) {
  if (document.querySelector('.setup')) return;
  const draft = loadDraft();
  const a = draft?.a || emptyAnswers();
  let step = draft?.step || 0;
  let editing = false; // opened from the summary: the button goes straight back to it

  const root = document.createElement('div');
  root.className = 'setup';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'suTitle');
  const behind = [...document.body.children].filter((el) => !el.inert && el.id !== 'toast');
  behind.forEach((el) => { el.inert = true; });
  document.body.append(root);
  document.body.classList.add('locked');
  const close = () => {
    root.remove();
    behind.forEach((el) => { el.inert = false; });
    document.body.classList.remove('locked');
  };
  const $ = (s) => root.querySelector(s);
  const share = (pct) => Math.round((monthlyIncome(a) * Number(pct)) / 100 / 5) * 5;

  /** Parts that follow the typed amounts, updated without redrawing the fields. */
  const live = () => {
    root.querySelectorAll('[data-when]').forEach((el) => { el.hidden = !num(read(a, el.dataset.when)); });
    const line = tally(step, a), el = $('.su-tally');
    el.innerHTML = line;
    el.hidden = !line;
    const pct = $('#suPct');
    if (!pct) return;
    pct.hidden = !monthlyIncome(a);
    const picked = a.savings.amount === '' ? null : num(a.savings.amount);
    pct.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(picked === share(b.dataset.pct))));
  };

  /** Draws the current page. keep: same page, so stay at the same place and focus this control. */
  const draw = (keep = '') => {
    const s = STEPS[step], scroll = $('.su-body')?.scrollTop || 0;
    saveDraft(step, a);
    root.innerHTML = `<header class="su-head">
        <button type="button" class="su-back" data-nav="-1" aria-label="${step ? 'Previous page' : 'Close setup'}">${icon(step ? 'left' : 'close', 22)}</button>
        <div class="su-prog" role="progressbar" aria-label="Setup progress" aria-valuemin="1" aria-valuemax="${STEPS.length}" aria-valuenow="${step + 1}">${STEPS.map((_, i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>
        ${s.next ? '' : '<button type="button" class="su-skip" data-skip="1">Skip</button>'}</header>
      <div class="su-body"><h1 id="suTitle" tabindex="-1">${s.title}</h1><p class="su-lead">${s.lead}</p>${s.body(a)}</div>
      <footer class="su-foot"><p class="su-tally" role="status"></p><button type="button" class="primary" data-nav="1">${s.next || (editing ? 'Back to summary' : 'Continue')}</button></footer>`;
    live();
    if (keep) { $('.su-body').scrollTop = scroll; $(keep)?.focus(); } else $('#suTitle').focus();
  };

  /** A custom row with an amount but no name: point at it instead of dropping it. */
  const missingName = () => {
    for (const list of ['moreBills', 'moreSpend']) {
      const i = a[list].findIndex((x) => num(x.amount) && !x.name.trim());
      const el = i >= 0 && $(`[data-in="${list}.${i}.name"]`);
      if (el) { el.classList.add('miss'); el.placeholder = 'Give it a name'; el.focus(); return true; }
    }
    return false;
  };

  const go = (by) => {
    if (by > 0 && missingName()) return;
    if (editing) { editing = false; step = STEPS.length - 1; draw(); return; }
    if (step + by < 0) { close(); return; }
    if (step + by >= STEPS.length) { close(); onDone(buildSnapshot(a)); return; }
    step += by;
    draw();
  };

  root.addEventListener('input', (ev) => {
    const path = ev.target.dataset.in;
    if (!path) return;
    write(a, path, ev.target.value);
    live();
    saveDraft(step, a);
  });
  root.addEventListener('focusin', (ev) => { if (ev.target.matches('.su-money input')) ev.target.select(); });
  root.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !ev.target.matches('input')) return;
    ev.preventDefault();
    const fields = [...root.querySelectorAll('.su-body input')].filter((el) => el.offsetParent);
    (fields[fields.indexOf(ev.target) + 1] || $('.su-foot .primary')).focus();
  });
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    const setField = (path, value) => { write(a, path, value); $(`[data-in="${path}"]`).value = value; live(); saveDraft(step, a); };
    if (d.set) { write(a, d.set, d.v); draw(`[data-set="${d.set}"][data-v="${d.v}"]`); }
    else if (d.pct) setField('savings.amount', String(share(d.pct)));
    else if (d.bump) setField(`spend.${d.name}`, String(Math.max(0, spending(a)[d.name] + Number(d.bump))));
    else if (d.add) { a[d.add].push({ name: '', amount: '', day: '' }); draw(`[data-in="${d.add}.${a[d.add].length - 1}.name"]`); }
    else if (d.del) { a[d.del].splice(Number(d.i), 1); draw(`[data-add="${d.del}"]`); }
    else if (d.go) { step = Number(d.go); editing = true; draw(); }
    else if (d.skip) { if (confirm('Skip the questions and start with a standard budget? You can change it any time in Settings.')) { close(); onSkip(); } }
    else if (d.nav) go(Number(d.nav));
  });
  draw();
}
