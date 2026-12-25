// Sharing a budget between Hesab accounts: the "Sharing" sheet (invite, people, switch budgets) and the
// invitation someone sees in their own app. Rules and storage: supabase/schema.sql.
import * as account from './account.js';
import { esc } from './format.js';
import { icon } from './icons.js';
import { SITE } from './native.js';

const $ = (s, el = document) => el.querySelector(s);
const ACCESS = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };
export const budgetName = (b) => (b.mine ? 'My budget' : `${b.owner_name}’s budget`);

const top = (title, right = '<button type="button" class="txt-btn" data-close>Done</button>') =>
  `<div class="sheet-h"><span style="width:56px"></span><b>${title}</b>${right}</div>`;

/**
 * app: { openSheet, closeSheet, toast, client(), budgetId(), connect(), open(id), accept(invite), decline(invite), startOwn() }
 * connected: this device shows a budget from the Hesab account.
 */
export function sharingSheet(app, { connected }) {
  if (!connected) { notConnected(app); return; }
  app.openSheet(`${top('Sharing')}<div class="sheet-scroll" id="shBody"><p class="empty">Loading…</p></div>`, {
    cls: 'tall', onMount: (wrap) => load(app, wrap),
  });
}

function notConnected(app) {
  app.openSheet(`${top('Share your budget')}
    <div class="sheet-scroll auth center-panel">
      <span class="auth-icon">${icon('user', 28)}</span>
      <h2 class="auth-title">Share your budget with someone</h2>
      <p class="auth-lead">You both see the same budget and shopping lists in your own Hesab app, and changes show up for both of you.</p>
      <p class="hint">Sharing works through your free Hesab account, so this budget is saved there first.</p>
      <button class="primary" id="shStart">${account.signedIn() ? 'Save to my account and continue' : 'Sign in or create an account'}</button>
    </div>`, { onMount: (wrap) => $('#shStart', wrap).addEventListener('click', () => app.connect()) });
}

async function load(app, wrap, note = '') {
  const body = $('#shBody', wrap);
  const client = app.client();
  let people, budgets, invites;
  try { [people, budgets, invites] = await Promise.all([client.people(app.budgetId()), client.list(), client.invites()]); }
  catch (err) {
    body.innerHTML = `<p class="empty">${esc(err.message)}</p><button class="ghost" id="shRetry">Try again</button>`;
    $('#shRetry', body).addEventListener('click', () => load(app, wrap));
    return;
  }
  const me = account.userId();
  const here = budgets.find((b) => b.id === app.budgetId());
  const owner = !!here?.mine;
  const others = budgets.filter((b) => b.id !== here?.id);

  body.innerHTML = `
    ${invites.map((i) => `<div class="card sh-invite"><span class="p-ic">${icon('user', 17)}</span><span class="p-t"><b>${esc(i.from_name || i.from_email)} invited you</b><small>${i.role === 'viewer' ? 'You can view their budget' : 'Use their budget together'}</small></span><button class="primary small" data-open="${esc(i.id)}">View</button></div>`).join('')}
    ${owner ? `
      <p class="hint">Enter the email the other person uses in Hesab. The invitation appears inside their app; there is no link to open.</p>
      <form id="shForm" novalidate>
        <div class="card form">
          <label><span>Email</span><input id="shEmail" type="email" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="name@example.com"></label>
          <div class="row"><span>Access</span><div class="seg small" id="shRole"><button type="button" class="on" data-r="editor">Can edit</button><button type="button" data-r="viewer">Can view</button></div></div>
        </div>
        <p class="form-error" role="alert" hidden></p>
        <button class="primary" type="submit">Invite</button>
      </form>${note}`
    : `<p class="hint">You’re using <b>${esc(here?.owner_name || 'someone')}’s budget</b>. ${here?.role === 'viewer' ? 'You can view it but not change it.' : 'You can both add and change entries.'}</p>`}
    <h3 class="grp">People</h3>
    <div class="card list">${people.map((p) => `<div class="row person">
      <span class="p-ic">${esc((p.name || p.email).slice(0, 1).toUpperCase())}</span>
      <span class="p-t"><b>${esc(p.name || p.email)}${p.user_id === me ? ' (you)' : ''}</b><small>${esc(p.invite_id ? 'Waiting for them to accept' : p.email)}</small></span>
      <small class="muted">${ACCESS[p.role]}</small>
      ${owner && p.role !== 'owner' ? `<button class="l-x" ${p.invite_id ? `data-cancel="${esc(p.invite_id)}"` : `data-rm="${esc(p.user_id)}"`} data-who="${esc(p.name || p.email)}" aria-label="Remove ${esc(p.name || p.email)}">${icon('close', 16, 2.2)}</button>` : ''}
    </div>`).join('')}</div>
    ${others.length || !owner ? `<h3 class="grp">Other budgets</h3><div class="card src-list">
      ${others.map((b) => `<button type="button" class="src" data-switch="${esc(b.id)}"><span class="src-ic">${icon(b.mine ? 'list' : 'user', 20)}</span><span class="src-t"><b>${esc(budgetName(b))}</b><small>${b.people > 1 ? `${b.people} people` : 'Only you'}</small></span>${icon('right', 16)}</button>`).join('')}
      ${budgets.some((b) => b.mine) ? '' : `<button type="button" class="src" id="shOwn"><span class="src-ic">${icon('plus', 20)}</span><span class="src-t"><b>Start my own budget</b><small>Separate from this one</small></span>${icon('right', 16)}</button>`}
    </div>` : ''}
    ${owner ? '' : '<button class="txt-btn bad center" id="shLeave">Leave this budget</button>'}`;

  const redo = (text) => load(app, wrap, text);
  const attempt = async (btn, work) => {
    btn.disabled = true;
    try { await work(); } catch (err) { app.toast(err.message, 'bad'); btn.disabled = false; }
  };
  body.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => invitationSheet(app, invites.find((i) => i.id === b.dataset.open))));
  body.querySelectorAll('[data-switch]').forEach((b) => b.addEventListener('click', () => app.open(b.dataset.switch)));
  $('#shOwn', body)?.addEventListener('click', () => app.startOwn());
  body.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => attempt(b, async () => { await client.cancelInvite(b.dataset.cancel); app.toast('Invitation cancelled'); await redo(); })));
  body.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm(`Remove ${b.dataset.who}? This budget will disappear from their app. The entries they added stay.`)) return;
    attempt(b, async () => { await client.removePerson(app.budgetId(), b.dataset.rm); app.toast('Removed'); await redo(); });
  }));
  $('#shLeave', body)?.addEventListener('click', (ev) => {
    if (!confirm(`Leave ${here?.owner_name || 'this'}’s budget? It disappears from your app; the entries you added stay in it.`)) return;
    attempt(ev.currentTarget, async () => { await client.removePerson(app.budgetId(), me); await app.open(null); });
  });
  if (owner) wireInvite(app, body, client, redo, people);
  $('#shTell', body)?.addEventListener('click', (ev) => tell(app, ev.currentTarget.dataset.email));
}

function wireInvite(app, body, client, redo, people) {
  let role = 'editor';
  const error = $('.form-error', body), input = $('#shEmail', body);
  const show = (text) => { error.textContent = text; error.hidden = !text; };
  input.addEventListener('input', () => show(''));
  $('#shRole', body).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-r]'); if (!b) return;
    role = b.dataset.r;
    body.querySelectorAll('#shRole button').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('#shForm', body).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const email = input.value.trim().toLowerCase();
    if (!account.validEmail(email)) { show('Enter a valid email address.'); input.focus(); return; }
    const btn = $('button[type=submit]', body); btn.disabled = true;
    try {
      await client.invite(app.budgetId(), email, role);
      if (people.some((p) => p.user_id && p.email.toLowerCase() === email)) { app.toast('Access updated'); await redo(); return; }
      app.toast('Invited');
      await redo(`<div class="card sh-done"><p><b>Invited.</b> When <b>${esc(email)}</b> opens Hesab and is signed in with that email, the invitation is there.</p>
        <button type="button" class="txt-btn" id="shTell" data-email="${esc(email)}">Don’t have Hesab yet? Send them the app</button></div>`);
    } catch (err) { show(err.message); btn.disabled = false; }
  });
}

/** Optional: a normal message with the app's address, for someone who doesn't have Hesab. */
async function tell(app, email) {
  const text = `I shared our budget with you in Hesab. Open the app and create an account with ${email}. The budget will be waiting for you.`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Hesab', text, url: SITE }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(`${text}\n${SITE}`); app.toast('Message copied'); } catch { prompt('Copy this message:', `${text} ${SITE}`); }
}

/** "Sara invited you": accept or not, right in the app. later: called when they put it off. */
export function invitationSheet(app, invite, { later = null, note = '' } = {}) {
  const who = esc(invite.from_name || invite.from_email);
  app.openSheet(`
    <div class="sheet-scroll auth center-panel">
      <span class="auth-icon">${icon('user', 28)}</span>
      <h2 class="auth-title">${who} shared a budget with you</h2>
      <p class="auth-lead">${invite.role === 'viewer' ? 'You can see their budget and shopping lists in your app.' : 'You both use the same budget and shopping lists, each in your own app.'}</p>
      <p class="hint">From ${esc(invite.from_email)}.${note ? ` ${esc(note)}` : ''}</p>
      <button class="primary" id="inYes">Join ${who}’s budget</button>
      <button class="ghost" id="inLater">Not now</button>
      <button class="txt-btn bad center" id="inNo">Decline</button>
    </div>`, { onMount: (wrap) => {
    $('#inYes', wrap).addEventListener('click', () => app.accept(invite));
    $('#inLater', wrap).addEventListener('click', () => { app.closeSheet(true); later?.(); });
    $('#inNo', wrap).addEventListener('click', async (ev) => {
      if (!confirm(`Decline the invitation from ${invite.from_name || invite.from_email}?`)) return;
      ev.currentTarget.disabled = true;
      await app.decline(invite);
      app.closeSheet(true); later?.();
    });
  } });
}

/** "Join a budget someone shared with me", when no invitation is waiting (or nobody is signed in). */
export function joinSheet(app, { signIn, check, oldLink }) {
  const u = account.user();
  app.openSheet(`${top('Join a budget', '<button type="button" class="txt-btn" data-close>Cancel</button>')}
    <div class="sheet-scroll auth center-panel">
      <span class="auth-icon">${icon('user', 28)}</span>
      <h2 class="auth-title">${u ? 'No invitation yet' : 'Join a shared budget'}</h2>
      <p class="auth-lead">${u ? `Ask them to open <b>Settings → Sharing</b> and invite <b>${esc(u.email)}</b>. It then appears here by itself.` : 'Sign in with the email address they invited. The budget will be waiting for you; there is no link to open.'}</p>
      <button class="primary" id="joGo">${u ? 'Check again' : 'Sign in or create an account'}</button>
      ${oldLink ? '<button class="txt-btn center" id="joOld">I have an older Google Sheet link</button>' : ''}
    </div>`, { onMount: (wrap) => {
    $('#joGo', wrap).addEventListener('click', () => (u ? check() : signIn()));
    $('#joOld', wrap)?.addEventListener('click', () => oldLink());
  } });
}
