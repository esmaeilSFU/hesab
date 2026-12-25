// Hesab account: sign up, sign in (email + password or Google), password reset, profile, sign out and
// deleting the account. Backed by Supabase Auth; the Supabase library is loaded only when accounts are
// set up in config.js, so the app stays small and works the same without them.
import { SUPABASE } from './config.js';
import * as native from './native.js';

let client = null;
let session = null;
let profile = null;
let profileFor = null; // the user id the profile was loaded for
let profileLoading = null;
let ready = null;
let started = false; // init() has found out whether someone is signed in
const listeners = new Set();

export const configured = () => !!(SUPABASE.url && SUPABASE.anonKey);
export const appURL = () => native.publicURL();

/** Call fn(event) whenever the user signs in or out, or their profile changes. Returns an unsubscribe. */
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = (event) => listeners.forEach((fn) => { try { fn(event); } catch (err) { console.error(err); } });

function loadLibrary() {
  if (window.supabase?.createClient) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/supabase.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load sign-in. Check your connection.'));
    document.head.appendChild(s);
  });
}

/** Errors Supabase sends back in the URL after an email link or Google sign-in, if any. */
function takeURLError() {
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  const desc = q.get('error_description') || h.get('error_description');
  const code = q.get('error_code') || h.get('error_code') || q.get('error') || h.get('error');
  if (!desc && !code) return null;
  if (h.has('state')) return null; // Google Sheets sign-in (google.js) handles its own errors
  history.replaceState(null, '', location.pathname);
  if (code === 'otp_expired') return 'This link has expired or was already used. Ask for a new one.';
  if (code === 'access_denied' && !desc) return 'Sign-in was cancelled.';
  return desc ? desc.replace(/\+/g, ' ') : 'Sign-in did not finish. Try again.';
}

/** Starts the account system. Resolves with an error message from a sign-in link, if there was one. */
export function init() {
  if (!configured()) return Promise.resolve(null);
  if (ready) return ready;
  ready = (async () => {
    const urlError = takeURLError();
    await loadLibrary();
    client = window.supabase.createClient(SUPABASE.url, SUPABASE.anonKey, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'hesab.auth' },
    });
    client.auth.onAuthStateChange((event, s) => {
      session = s;
      if (event === 'INITIAL_SESSION') started = true;
      if (!s) { profile = null; profileFor = null; }
      emit(event);
      // Supabase calls must not be awaited inside this callback, so the profile loads just after it.
      if (s && ['SIGNED_IN', 'USER_UPDATED', 'INITIAL_SESSION'].includes(event)) setTimeout(() => loadProfile({ force: event === 'USER_UPDATED' }), 0);
    });
    const { data } = await client.auth.getSession();
    session = data.session;
    if (session) await loadProfile();
    return urlError;
  })().catch((err) => { console.error(err); ready = null; return null; });
  return ready;
}

/** Loads the profile once per signed-in user (again only when forced); calls at the same time share one request. */
function loadProfile({ force = false } = {}) {
  if (!client || !session) return Promise.resolve(null);
  const id = session.user.id;
  if (!force && profileFor === id) return Promise.resolve(profile);
  if (profileLoading) return profileLoading;
  profileLoading = (async () => {
    const { data, error } = await client.from('profiles').select('display_name, created_at').eq('id', id).maybeSingle();
    if (!error && session?.user.id === id) { profile = data; profileFor = id; emit('PROFILE'); }
    return profile;
  })().catch(() => profile).finally(() => { profileLoading = null; });
  return profileLoading;
}

// ───────────── who is signed in

export const signedIn = () => !!session;
/** False while the app is still finding out whether someone is signed in. */
export const isStarted = () => started || !configured();
export const userId = () => session?.user.id || null;
/** The Supabase client for the budget tables (null until init() has finished). */
export const db = () => client;

/** The signed-in user, ready to show: name, email, photo, how they sign in. Null when signed out. */
export function user() {
  if (!session) return null;
  const u = session.user, meta = u.user_metadata || {};
  const providers = u.app_metadata?.providers || (u.app_metadata?.provider ? [u.app_metadata.provider] : []);
  const email = u.email || '';
  return {
    id: u.id,
    email,
    name: (profile?.display_name || meta.full_name || meta.name || email.split('@')[0] || '').trim(),
    photo: /^https:\/\//.test(meta.avatar_url || meta.picture || '') ? (meta.avatar_url || meta.picture) : '',
    providers,
    hasPassword: providers.includes('email'),
    since: profile?.created_at || u.created_at,
  };
}

export function initials(name = '', email = '') {
  const parts = (name || email).replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

// ───────────── checks shared by the forms

export const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim());
export const PASSWORD_MIN = 8;
/** Null when the password is good enough, otherwise what is wrong with it. */
export function passwordProblem(pw) {
  if (pw.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Use letters and at least one number.';
  return null;
}

/** Turns Supabase errors into plain sentences for people. */
export function friendly(err) {
  const code = err?.code || '', msg = String(err?.message || err || '');
  if (!navigator.onLine || /fetch|network|load failed/i.test(msg)) return 'Can’t reach Hesab right now. Check your connection and try again.';
  const byCode = {
    invalid_credentials: 'Wrong email or password.',
    email_not_confirmed: 'Confirm your email first: open the link we sent you.',
    user_already_exists: 'An account with this email already exists. Sign in instead.',
    email_exists: 'An account with this email already exists. Sign in instead.',
    weak_password: 'Choose a stronger password: at least 8 characters with letters and a number.',
    same_password: 'The new password must be different from the old one.',
    over_email_send_rate_limit: 'Too many emails were sent. Wait a few minutes and try again.',
    over_request_rate_limit: 'Too many tries. Wait a minute and try again.',
    email_address_invalid: 'This email address is not valid.',
    signup_disabled: 'New accounts are closed for now.',
    session_not_found: 'You were signed out. Sign in again.',
    reauthentication_needed: 'For your security, sign in again first.',
    otp_expired: 'This code has expired or is wrong. Check it, or ask for a new one.',
    otp_disabled: 'Codes are turned off for this project.',
  };
  if (byCode[code]) return byCode[code];
  if (/invalid login/i.test(msg)) return byCode.invalid_credentials;
  if (/rate limit/i.test(msg)) return byCode.over_request_rate_limit;
  return msg || 'Something went wrong. Try again.';
}

async function call(promise) {
  const { data, error } = await promise;
  if (error) throw Object.assign(new Error(friendly(error)), { code: error.code });
  return data;
}
const need = async () => { await init(); if (!client) throw new Error('Accounts are not available right now. Try again later.'); };

// ───────────── sign up, sign in, sign out

/** Creates an account. Resolves { confirm: true } when the user must open the email link first. */
export async function signUp({ name, email, password }) {
  await need();
  const data = await call(client.auth.signUp({
    email: email.trim(), password,
    options: { data: { full_name: name.trim() }, emailRedirectTo: appURL() },
  }));
  return { confirm: !data.session };
}

export async function signIn({ email, password }) {
  await need();
  await call(client.auth.signInWithPassword({ email: email.trim(), password }));
}

let googleCheck = null;
/** Whether Google sign-in is turned on for this project (asked once). Unknown counts as on. */
function googleEnabled() {
  googleCheck ||= fetch(`${SUPABASE.url}/auth/v1/settings`, { headers: { apikey: SUPABASE.anonKey } })
    .then((r) => (r.ok ? r.json() : null)).then((j) => j?.external?.google !== false).catch(() => true);
  return googleCheck;
}

/** The web client of the Google project that knows the store app. The account server accepts proofs made for it. */
export const GOOGLE_CLIENT = '887867729140-g5unhqc514mcenrlq89glecrtn6livc0.apps.googleusercontent.com';

/** On the website: leaves for Google's page and comes back signed in. In the phone app: Google's own sheet, no page change. */
export async function signInWithGoogle() {
  await need();
  if (!(await googleEnabled())) { googleCheck = null; throw new Error('Google sign-in isn’t available yet. Use your email address instead.'); }
  if (native.isNative()) {
    const proof = await native.identity(GOOGLE_CLIENT).catch((err) => {
      const why = native.reason(err);
      throw Object.assign(new Error(native.REASONS[why]), { code: why });
    });
    await call(client.auth.signInWithIdToken({ provider: 'google', token: proof.idToken, ...(proof.nonce ? { nonce: proof.nonce } : {}) }));
    return;
  }
  await call(client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: appURL(), queryParams: { prompt: 'select_account' } } }));
}

export async function sendPasswordReset(email) {
  await need();
  await call(client.auth.resetPasswordForEmail(email.trim(), { redirectTo: appURL() }));
}

export async function resendConfirmation(email) {
  await need();
  await call(client.auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: appURL() } }));
}

// Email codes: the confirmation and reset emails carry a short code that is typed into the app. Links
// would open in the phone's browser, which on iPhone does not share storage with the installed app.
export const CODE_LENGTH = { min: 6, max: 10 };
export const cleanCode = (v) => String(v).replace(/\D/g, '').slice(0, CODE_LENGTH.max);

/** Finishes creating an account with the code from the confirmation email; signs the user in. */
export async function verifySignupCode(email, code) {
  await need();
  await call(client.auth.verifyOtp({ email: email.trim(), token: cleanCode(code), type: 'signup' }));
}

/** Checks the code from the password reset email; signs the user in so a new password can be set. */
export async function verifyResetCode(email, code) {
  await need();
  await call(client.auth.verifyOtp({ email: email.trim(), token: cleanCode(code), type: 'recovery' }));
}

/** everywhere: also sign out on every other phone and computer. */
export async function signOut({ everywhere = false } = {}) {
  await need();
  const { error } = await client.auth.signOut({ scope: everywhere ? 'global' : 'local' });
  if (!error) return;
  // This device is signed out either way; only a failed "everywhere" is worth reporting.
  await client.auth.signOut({ scope: 'local' }).catch(() => {});
  if (everywhere && error.code !== 'session_not_found') throw new Error(friendly(error));
}

// ───────────── profile and security

export async function updateName(name) {
  await need();
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!clean) throw new Error('Enter your name.');
  await call(client.from('profiles').update({ display_name: clean }).eq('id', session.user.id));
  profile = { ...(profile || {}), display_name: clean };
  emit('PROFILE');
}

export async function setPassword(password) {
  await need();
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  await call(client.auth.updateUser({ password }));
}

/** Deletes the account and everything stored with it on the server, then signs out here. */
export async function deleteAccount() {
  await need();
  await call(client.rpc('delete_my_account'));
  await client.auth.signOut({ scope: 'local' }).catch(() => {});
}

/** Subscribes to the one-time "set a new password" moment after opening a reset link. */
export function onPasswordRecovery(fn) { return onChange((event) => { if (event === 'PASSWORD_RECOVERY') fn(); }); }
