// Account screens: sign in, create account, reset password, set a new password, and the Account page
// in Settings (profile, sign-in & security, sign out, delete account).
import * as account from './account.js';
import { isNative } from './native.js';
import { esc } from './format.js';
import { icon } from './icons.js';

let ui = { openSheet: null, closeSheet: null, toast: null,
  beforeSignOut: () => true, afterSignOut: () => {}, deleteNote: () => '' };
/** Gives this module the app's bottom-sheet and toast helpers. */
export function setup(helpers) { ui = { ...ui, ...helpers }; }

const $ = (s, el = document) => el.querySelector(s);
const GOOGLE_G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
const OAUTH_FLAG = 'hesab.acct.oauth';
const monthYear = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric' });

export function avatar(u, size = 42) {
  const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px`;
  return u.photo
    ? `<img class="avatar" src="${esc(u.photo)}" alt="" width="${size}" height="${size}" style="${style}" referrerpolicy="no-referrer">`
    : `<span class="avatar" style="${style}" aria-hidden="true">${esc(account.initials(u.name, u.email))}</span>`;
}

// ───────────── Settings: the card at the top, and the Account page

/** The card at the top of Settings, or '' when accounts are not set up. */
export function card() {
  if (!account.configured()) return '';
  const u = account.user();
  if (!u) {
    return `<button type="button" class="card settings-account account-card" data-act="accountSignIn">
      <span class="settings-account-mark">${icon('user', 22)}</span>
      <span><b>Sign in to Hesab</b><small>Create a free account or sign in</small></span>${icon('right', 17)}</button>`;
  }
  return `<button type="button" class="card settings-account account-card" data-act="settingsPage" data-page="account">
    ${avatar(u, 46)}<span><b class="ellip">${esc(u.name || 'Your account')}</b><small class="ellip">${esc(u.email)}</small></span>${icon('right', 17)}</button>`;
}

const providerName = (p) => ({ google: 'Google', email: 'Email and password', apple: 'Apple' })[p] || p;

/** The Account page. dataWhere says where the budget itself is kept (it is not part of the account yet). */
export function page({ dataWhere = '' } = {}) {
  const u = account.user();
  if (!u) return `<p class="hint">You are signed out.</p><button class="primary" data-act="accountSignIn">Sign in</button>`;
  return `
    <div class="account-hero">${avatar(u, 76)}<h2>${esc(u.name || 'Your account')}</h2><p>${esc(u.email)}</p></div>
    <h3 class="grp">Profile</h3>
    <form class="card form" id="acctNameForm" novalidate>
      <label><span>Name</span><input id="acctName" name="name" autocomplete="name" maxlength="60" value="${esc(u.name)}" enterkeyhint="done"></label>
      <div class="row"><span>Email</span><b class="muted ellip">${esc(u.email)}</b></div>
    </form>
    <h3 class="grp">Sign-in & security</h3>
    <div class="card form">
      <div class="row"><span>Signed in with</span><b class="ellip">${esc(u.providers.map(providerName).join(', ') || 'Email')}</b></div>
      <button type="button" class="row act" id="acctPassword">${icon('lock', 18)}<span>${u.hasPassword ? 'Change password' : 'Add a password'}</span></button>
      ${u.since ? `<div class="row"><span>Member since</span><b>${esc(monthYear.format(new Date(u.since)))}</b></div>` : ''}
      ${dataWhere ? `<div class="row"><span>Budget data</span><b class="ellip">${esc(dataWhere)}</b></div>` : ''}
    </div>
    ${u.hasPassword ? '' : '<p class="hint">Add a password to also sign in with your email address.</p>'}
    <div class="card form">
      <button type="button" class="row act" id="acctSignOut">${icon('logout', 18)}<span>Sign out</span></button>
      <button type="button" class="row act" id="acctSignOutAll">${icon('logout', 18)}<span>Sign out on all devices</span></button>
    </div>
    <h3 class="grp">Danger zone</h3>
    <div class="card form"><button type="button" class="row act bad" id="acctDelete">${icon('trash', 18)}<span>Delete account</span></button></div>
    <p class="hint">${esc(ui.deleteNote() ? 'Deleting your account removes your profile and the budget saved in it from Hesab\'s servers.' : 'Deleting your account removes your profile from Hesab\'s servers. The budget saved on this device is not touched.')}</p>`;
}

/** Wires up the Account page after it is on screen. */
export function mount(wrap) {
  const nameInput = $('#acctName', wrap);
  if (nameInput) {
    const save = async () => {
      const u = account.user();
      const v = nameInput.value.trim();
      if (!u || v === u.name) return;
      if (!v) { nameInput.value = u.name; ui.toast('Your name can’t be empty.', 'bad'); return; }
      try { await account.updateName(v); ui.toast('Name saved'); } catch (err) { ui.toast(err.message, 'bad'); nameInput.value = u.name; }
    };
    $('#acctNameForm', wrap).addEventListener('submit', (ev) => { ev.preventDefault(); nameInput.blur(); });
    nameInput.addEventListener('change', save);
  }
  $('#acctPassword', wrap)?.addEventListener('click', () => passwordSheet({ recovery: false }));
  const out = async (everywhere) => {
    if (!ui.beforeSignOut({ everywhere })) return;
    try {
      await account.signOut({ everywhere });
      ui.afterSignOut();
      ui.toast(everywhere ? 'Signed out on all devices' : 'Signed out');
    } catch (err) { ui.toast(err.message, 'bad'); }
  };
  $('#acctSignOut', wrap)?.addEventListener('click', () => out(false));
  $('#acctSignOutAll', wrap)?.addEventListener('click', () => out(true));
  $('#acctDelete', wrap)?.addEventListener('click', () => deleteSheet());
}

// ───────────── shared form pieces

const field = ({ id, label, type = 'text', auto, placeholder = '', value = '', extra = '' }) =>
  `<label><span>${label}</span><input id="${id}" name="${id}" type="${type}" autocomplete="${auto}" placeholder="${esc(placeholder)}" value="${esc(value)}" autocapitalize="${type === 'text' && auto === 'name' ? 'words' : 'off'}" spellcheck="false" ${extra}>${type === 'password' ? `<button type="button" class="pw-eye" data-eye="${id}" aria-label="Show password">${icon('eye', 19)}</button>` : ''}</label>`;

function wireEyes(wrap) {
  wrap.querySelectorAll('[data-eye]').forEach((b) => b.addEventListener('click', () => {
    const inp = $(`#${b.dataset.eye}`, wrap), show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    b.innerHTML = icon(show ? 'eyeOff' : 'eye', 19);
    b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  }));
}

function showError(wrap, msg) {
  const el = $('.form-error', wrap);
  el.textContent = msg || '';
  el.hidden = !msg;
}

/** Runs a form action with the button showing progress; errors appear above the button. */
async function busy(wrap, btn, label, fn) {
  const text = btn.textContent;
  btn.disabled = true; btn.textContent = label; showError(wrap, '');
  try { return await fn(); } catch (err) { showError(wrap, err.message); return undefined; } finally { btn.disabled = false; btn.textContent = text; }
}

// ───────────── sign in, create account, forgot password

const TITLES = {
  signin: ['Sign in', 'Welcome back to Hesab.'],
  signup: ['Create your account', 'Free. Takes less than a minute.'],
  reset: ['Reset password', 'We’ll email you a code to choose a new password.'],
};

/** Opens the sign-in sheet. view: 'signin', 'signup' or 'reset'. */
export function openAuth(view = 'signin', { email = '' } = {}) {
  if (!account.configured()) { ui.toast('Accounts are not available yet.', 'bad'); return; }
  const [title, lead] = TITLES[view];
  const google = view !== 'reset'
    ? `<button type="button" class="ghost g-btn" id="authGoogle">${GOOGLE_G}Continue with Google</button><div class="or"><span>or</span></div>`
    : '';
  const fields = [
    view === 'signup' ? field({ id: 'authName', label: 'Name', auto: 'name', placeholder: 'Your name', extra: 'maxlength="60" required' }) : '',
    field({ id: 'authEmail', label: 'Email', type: 'email', auto: view === 'signin' ? 'username' : 'email', placeholder: 'you@example.com', value: email, extra: 'inputmode="email" required' }),
    view !== 'reset' ? field({ id: 'authPass', label: 'Password', type: 'password', auto: view === 'signup' ? 'new-password' : 'current-password', placeholder: view === 'signup' ? 'At least 8 characters' : '', extra: 'required' }) : '',
  ].join('');
  const below = {
    signin: `<button type="button" class="txt-btn small center" data-view="reset">Forgot password?</button>
      <p class="auth-switch">New to Hesab? <button type="button" class="link" data-view="signup">Create an account</button></p>`,
    signup: `<p class="hint">Use 8 or more characters with letters and a number.</p>
      <p class="auth-switch">Already have an account? <button type="button" class="link" data-view="signin">Sign in</button></p>
      <p class="hint center">By creating an account you agree to how Hesab handles your data, explained in the <a href="privacy.html" target="_blank" rel="noopener">privacy policy</a>.</p>`,
    reset: `<p class="auth-switch"><button type="button" class="link" data-view="signin">Back to sign in</button></p>`,
  }[view];
  const submit = { signin: 'Sign in', signup: 'Create account', reset: 'Send code' }[view];

  ui.openSheet(`
    <div class="sheet-h"><button type="button" class="txt-btn" data-close>Cancel</button><b></b><span style="width:56px"></span></div>
    <div class="sheet-scroll auth">
      <h2 class="auth-title">${title}</h2><p class="auth-lead">${lead}</p>
      ${google}
      <form id="authForm" novalidate>
        <div class="card form">${fields}</div>
        <p class="form-error" role="alert" hidden></p>
        <button class="primary" type="submit">${submit}</button>
      </form>
      ${below}
    </div>`, { cls: 'tall', onMount: (wrap) => {
    wireEyes(wrap);
    wrap.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => openAuth(b.dataset.view, { email: $('#authEmail', wrap).value })));
    $('#authGoogle', wrap)?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        sessionStorage.setItem(OAUTH_FLAG, '1');
        await account.signInWithGoogle();
        // The website has left for Google by now; the phone app is still here, already signed in.
        if (isNative()) { ui.closeSheet(); afterRedirect(); }
      } catch (err) {
        sessionStorage.removeItem(OAUTH_FLAG);
        if (err.code !== 'cancelled') showError(wrap, err.message);
        btn.disabled = false;
      }
    });
    $('#authForm', wrap).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const name = $('#authName', wrap)?.value.trim() || '';
      const email = $('#authEmail', wrap).value.trim();
      const password = $('#authPass', wrap)?.value || '';
      if (view === 'signup' && !name) { showError(wrap, 'Enter your name.'); $('#authName', wrap).focus(); return; }
      if (!account.validEmail(email)) { showError(wrap, 'Enter a valid email address.'); $('#authEmail', wrap).focus(); return; }
      if (view === 'signin' && !password) { showError(wrap, 'Enter your password.'); $('#authPass', wrap).focus(); return; }
      if (view === 'signup') {
        const problem = account.passwordProblem(password);
        if (problem) { showError(wrap, problem); $('#authPass', wrap).focus(); return; }
      }
      const btn = ev.submitter || $('button[type=submit]', wrap);
      if (view === 'signin') {
        const ok = await busy(wrap, btn, 'Signing in…', () => account.signIn({ email, password }).then(() => true));
        if (ok) { ui.closeSheet(); ui.toast(`Signed in as ${email}`); }
      } else if (view === 'signup') {
        const res = await busy(wrap, btn, 'Creating account…', () => account.signUp({ name, email, password }));
        if (res?.confirm) checkEmail('signup', email);
        else if (res) { ui.closeSheet(); ui.toast('Welcome to Hesab'); }
      } else {
        const ok = await busy(wrap, btn, 'Sending…', () => account.sendPasswordReset(email).then(() => true));
        if (ok) checkEmail('reset', email);
      }
    });
    setTimeout(() => $(view === 'signup' ? '#authName' : '#authEmail', wrap)?.focus(), 350);
  } });
}

/** "Enter the code we emailed": finishes creating an account, or opens "choose a new password". */
function checkEmail(kind, email) {
  const { min, max } = account.CODE_LENGTH;
  ui.openSheet(`
    <div class="sheet-h"><button type="button" class="txt-btn" data-close>Cancel</button><b></b><span style="width:56px"></span></div>
    <div class="sheet-scroll auth center-panel">
      <span class="auth-icon">${icon('mail', 30)}</span>
      <h2 class="auth-title">Check your email</h2>
      <p class="auth-lead">We sent a code to <b>${esc(email)}</b>. Enter it here to ${kind === 'signup' ? 'finish creating your account' : 'choose a new password'}.</p>
      <form id="codeForm" novalidate>
        <input class="code-in" id="authCode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="${max}" placeholder="Code" aria-label="Code from the email" spellcheck="false">
        <p class="form-error" role="alert" hidden></p>
        <button class="primary" type="submit" disabled>${kind === 'signup' ? 'Create account' : 'Continue'}</button>
      </form>
      <p class="hint">Can’t find it? Look in your spam or junk folder. The code works for one hour.</p>
      <button type="button" class="ghost" id="authResend">Send a new code</button>
      <button type="button" class="txt-btn center" id="authBack">${kind === 'signup' ? 'Use a different email' : 'Back to sign in'}</button>
    </div>`, { onMount: (wrap) => {
    const input = $('#authCode', wrap), submit = $('button[type=submit]', wrap), resend = $('#authResend', wrap);
    let timer = null;
    const stop = () => clearInterval(timer);
    const cooldown = () => {
      let left = 60; resend.disabled = true; resend.textContent = `Send a new code in ${left}s`;
      stop();
      timer = setInterval(() => {
        left -= 1;
        resend.textContent = left > 0 ? `Send a new code in ${left}s` : 'Send a new code';
        if (left <= 0) { stop(); resend.disabled = false; }
      }, 1000);
    };
    cooldown();
    wrap.addEventListener('click', (ev) => { if (ev.target.closest('[data-close]')) stop(); });

    input.addEventListener('input', () => {
      input.value = account.cleanCode(input.value);
      submit.disabled = input.value.length < min;
      showError(wrap, '');
    });
    $('#codeForm', wrap).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (input.value.length < min) return;
      const verify = kind === 'signup' ? account.verifySignupCode : account.verifyResetCode;
      const ok = await busy(wrap, submit, 'Checking…', () => verify(email, input.value).then(() => true));
      if (!ok) { input.select(); return; }
      stop();
      if (kind === 'signup') { ui.closeSheet(); ui.toast('Welcome to Hesab'); }
      else passwordSheet({ recovery: true });
    });
    resend.addEventListener('click', async () => {
      const ok = await busy(wrap, resend, 'Sending…', () => (kind === 'signup' ? account.resendConfirmation(email) : account.sendPasswordReset(email)).then(() => true));
      if (ok) { ui.toast('New code sent'); cooldown(); input.value = ''; submit.disabled = true; input.focus(); }
    });
    $('#authBack', wrap).addEventListener('click', () => { stop(); openAuth(kind === 'signup' ? 'signup' : 'signin', { email }); });
    setTimeout(() => input.focus(), 350);
  } });
}

// ───────────── passwords

/** Change or add a password; recovery: true after opening a reset link. */
export function passwordSheet({ recovery = false } = {}) {
  ui.openSheet(`
    <div class="sheet-h"><button type="button" class="txt-btn" data-close>Cancel</button><b>${recovery ? 'New password' : 'Password'}</b><span style="width:56px"></span></div>
    <div class="sheet-scroll auth">
      <p class="auth-lead">${recovery ? 'Choose a new password for your Hesab account.' : 'Choose a password with 8 or more characters, letters and a number.'}</p>
      <form id="pwForm" novalidate>
        <div class="card form">
          ${field({ id: 'pwNew', label: 'New', type: 'password', auto: 'new-password', placeholder: 'At least 8 characters', extra: 'required' })}
          ${field({ id: 'pwAgain', label: 'Confirm', type: 'password', auto: 'new-password', placeholder: 'Type it again', extra: 'required' })}
        </div>
        <p class="form-error" role="alert" hidden></p>
        <button class="primary" type="submit">Save password</button>
      </form>
    </div>`, { onMount: (wrap) => {
    wireEyes(wrap);
    $('#pwForm', wrap).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const a = $('#pwNew', wrap).value, b = $('#pwAgain', wrap).value;
      const problem = account.passwordProblem(a);
      if (problem) { showError(wrap, problem); return; }
      if (a !== b) { showError(wrap, 'The two passwords don’t match.'); return; }
      const ok = await busy(wrap, ev.submitter || $('button[type=submit]', wrap), 'Saving…', () => account.setPassword(a).then(() => true));
      if (ok) { ui.closeSheet(); ui.toast('Password saved'); }
    });
    setTimeout(() => $('#pwNew', wrap)?.focus(), 350);
  } });
}

// ───────────── delete account

function deleteSheet() {
  const u = account.user();
  if (!u) return;
  ui.openSheet(`
    <div class="sheet-h"><button type="button" class="txt-btn" data-close>Cancel</button><b>Delete account</b><span style="width:56px"></span></div>
    <div class="sheet-scroll auth">
      <span class="auth-icon bad">${icon('alert', 28)}</span>
      <p class="auth-lead">This permanently deletes the Hesab account <b>${esc(u.email)}</b> and its profile. It can’t be undone.</p>
      <p class="hint">${esc(ui.deleteNote() || 'Your budget on this device stays here. Save a backup first if you plan to stop using Hesab.')}</p>
      <form id="delForm" novalidate>
        <div class="card form"><label><span>Type DELETE</span><input id="delWord" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="DELETE"></label></div>
        <p class="form-error" role="alert" hidden></p>
        <button class="primary danger" type="submit" disabled>Delete my account</button>
      </form>
    </div>`, { onMount: (wrap) => {
    const word = $('#delWord', wrap), btn = $('button[type=submit]', wrap);
    word.addEventListener('input', () => { btn.disabled = word.value.trim().toUpperCase() !== 'DELETE'; });
    $('#delForm', wrap).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (btn.disabled) return;
      const ok = await busy(wrap, btn, 'Deleting…', () => account.deleteAccount().then(() => true));
      if (ok) { ui.closeSheet(); ui.afterSignOut(); ui.toast('Your account was deleted'); }
    });
  } });
}

/** After coming back from Google: says who is signed in. Call once account.init() has finished. */
export function afterRedirect() {
  if (!sessionStorage.getItem(OAUTH_FLAG)) return;
  sessionStorage.removeItem(OAUTH_FLAG);
  const u = account.user();
  if (u) ui.toast(`Signed in as ${u.email}`);
}
