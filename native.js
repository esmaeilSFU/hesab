// The App Store / Google Play app (Capacitor): Google sign-in through Google's own phone software, because
// Google refuses its sign-in web page inside an app. On the website only the addresses here are used.
// The app has no bundler, so plugins are called through the bridge Capacitor puts on window.

/** The public website: links sent to other people must point here, not to the app's internal address. */
export const SITE = 'https://hesab.paragenic.ca/';
/** The first address. It still works, for people whose budget is saved in the browser there (see moving.js). */
export const isOldSite = () => !isNative() && globalThis.location?.hostname === 'esmaeilsfu.github.io';
/** The web client of the Google project that knows the store app. The account server accepts proofs made for it. */
export const CLIENT_ID = '887867729140-g5unhqc514mcenrlq89glecrtn6livc0.apps.googleusercontent.com';
export const isNative = () => !!globalThis.Capacitor?.isNativePlatform?.();

const plugin = (method, options = {}) => globalThis.Capacitor.nativePromise('GoogleSignIn', method, options);

/** The address this app runs at, where sign-in pages come back to. */
export const publicURL = () => (isNative() ? SITE : location.origin + location.pathname.replace(/index\.html$/, ''));

/** The address to give to other people and other devices. */
export const shareURL = () => (isOldSite() ? SITE : publicURL());

/** Opens a web page in the phone's browser, outside the app. */
export const openOutside = (url) => window.open(url, '_blank', 'noopener');

/** The Android app can't download files: it needs Android's own save screen. The iPhone app has the share sheet. */
export const hasSaveScreen = () => isNative() && globalThis.Capacitor.getPlatform?.() === 'android';
/** True when saved, false when the person closed the save screen. Throws when the file could not be written. */
export const saveWithScreen = async (name, text, mime) => (await globalThis.Capacitor.nativePromise('SaveFile', 'save', { name, text, mime })).saved === true;

let started = null;
/** The phone's sign-in always takes the *web* client id; Google matches the app by its package name and signature. */
function start() {
  started ||= plugin('initialize', { clientId: CLIENT_ID }).catch((err) => { started = null; throw err; });
  return started;
}

/** 'cancelled', 'noaccount', 'setup' (this build isn't registered with Google), 'network' or 'other'. */
export function reason(err) {
  const code = err?.code || '', msg = String(err?.message || '');
  if (/CANCELED$/.test(code)) return 'cancelled';
  if (code === 'NO_CREDENTIAL_AVAILABLE') return 'noaccount';
  if (code === 'PROVIDER_CONFIGURATION_ERROR' || /GIDClientID|client ?id|reauth|DEVELOPER_ERROR|^10:|\b28444\b/i.test(code + ' ' + msg)) return 'setup';
  if (navigator.onLine === false || /network|offline|internet|^7:/i.test(msg)) return 'network';
  return 'other';
}

export const REASONS = {
  cancelled: 'Google sign-in was cancelled.',
  noaccount: 'There is no Google account on this phone. Add one in the phone’s settings, then try again.',
  setup: 'Google sign-in isn’t ready in this version of the app yet.',
  network: 'Can’t reach Google right now. Check your connection and try again.',
  other: 'Google sign-in did not finish. Try again.',
};

/** Access to the given scopes. Shows Google's screen only when the person hasn't agreed to them yet. */
export async function accessToken(scopes) {
  await start();
  return (await plugin('authorize', { scopes })).accessToken;
}

/** Who the person is, as proof for the Hesab account: { idToken, nonce }. */
export async function identity() {
  await start();
  // Google gets only the hash; the account server gets the original, so a stolen proof can't be reused.
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce)));
  const hashed = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  const { idToken } = await plugin('signIn', { nonce: hashed });
  // The iPhone software can't take our nonce, so it is only passed on when the proof really carries it.
  return { idToken, nonce: idToken && claims(idToken).nonce === hashed ? nonce : undefined };
}

function claims(jwt) {
  try { return JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; }
}

export const signOut = () => plugin('signOut').catch(() => {});
