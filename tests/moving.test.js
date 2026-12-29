import { test, describe, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';

let native, moving, g;
const at = (host, pathname = '/') => { globalThis.location = { hostname: host, origin: `https://${host}`, pathname }; };
before(async () => {
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  at('hesab.paragenic.ca');
  native = await import('../native.js'); moving = await import('../moving.js'); g = await import('../google.js');
});
afterEach(() => { delete globalThis.Capacitor; localStorage.removeItem('hesab.moveLater'); });

describe('Moving to the new address', () => {
  test('nothing about moving shows at the new address or in the store app', () => {
    at('hesab.paragenic.ca');
    assert.equal(moving.bannerHTML() + moving.welcomeHTML(), '');
    at('esmaeilsfu.github.io', '/hesab/');
    globalThis.Capacitor = { isNativePlatform: () => true };
    assert.equal(moving.bannerHTML() + moving.welcomeHTML(), '');
  });
  test('the old address shows it, and "not now" hides it for a while', () => {
    at('esmaeilsfu.github.io', '/hesab/');
    assert.match(moving.bannerHTML(), /hesab\.paragenic\.ca/);
    moving.later();
    assert.equal(moving.bannerHTML(), '');
  });
  test('at the old address sign-in still returns there, but shared links use the new one', () => {
    at('esmaeilsfu.github.io', '/hesab/');
    assert.equal(g.redirectURI(), 'https://esmaeilsfu.github.io/hesab/');
    assert.equal(native.shareURL(), 'https://hesab.paragenic.ca/');
    assert.equal(g.joinLink('abc', 'writer'), 'https://hesab.paragenic.ca/?join=abc');
  });
  test('only a budget saved on the device needs a backup file', () => {
    for (const mode of ['local', 'cloud', 'google', 'sheet', 'demo']) assert.equal(/id="moveBackup"/.test(moving.guideHTML(mode)), mode === 'local', mode);
  });
  test('changes that have not synced are pointed out', () => {
    assert.match(moving.guideHTML('cloud', { pending: 2 }), /2 changes haven’t synced/);
    assert.doesNotMatch(moving.guideHTML('cloud', { pending: 0 }), /synced yet/);
  });
});
