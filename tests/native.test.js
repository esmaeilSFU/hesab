import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// A stand-in for the phone: what Google's software answers, and what the app asked it.
let answer, asked;
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;
let g, native;

before(async () => {
  globalThis.location = { origin: 'https://localhost', pathname: '/' };
  globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
  globalThis.Capacitor = { isNativePlatform: () => true, nativePromise: async (name, method, options) => { asked.push([method, options]); return answer(method, options); } };
  native = await import('../native.js');
  g = await import('../google.js');
});
beforeEach(() => {
  asked = []; answer = () => ({});
  globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
  globalThis.fetch = async () => new Response('{"permissions":[]}');
});
const signIn = (opts) => new Promise((resolve) => { g.onNativeSignIn(resolve); g.signIn(opts); });
const asks = () => asked.filter(([m]) => m === 'authorize').length;

describe('Google in the phone app', () => {
  test('signing in stays in the app and carries on with what it was for', async () => {
    answer = () => ({ accessToken: 't1' });
    const back = await signIn({ after: 'create' });
    assert.deepEqual([back.ok, back.after], [true, 'create']);
    assert.equal(g.hasToken(), true);
    assert.deepEqual(asked.find(([m]) => m === 'authorize')[1].scopes, [g.GOOGLE.scope]);
  });
  test('cancelling is reported and changes nothing', async () => {
    answer = (m) => { if (m === 'authorize') throw Object.assign(new Error('x'), { code: 'AUTHORIZATION_CANCELED' }); return {}; };
    const back = await signIn({ after: 'join' });
    assert.deepEqual([back.ok, back.error], [false, 'access_denied']);
    assert.equal(g.hasToken(), false);
  });
  test('access is renewed by itself, once for calls at the same time', async () => {
    answer = () => ({ accessToken: 't2' });
    await signIn({ after: '' });
    sessionStorage.setItem('hesab.g.tokenExp', '0'); // as after an hour, or reopening the app
    asked = [];
    await Promise.all([g.listPeople('a'), g.listPeople('b')]);
    assert.equal(asks(), 1);
  });
  test('a token Google refuses is not used again and the app asks to sign in', async () => {
    answer = () => ({ accessToken: 't3' });
    await signIn({ after: '' });
    globalThis.fetch = async () => new Response('{}', { status: 401 });
    await assert.rejects(g.listPeople('a'), { code: 'auth' });
    await assert.rejects(g.listPeople('a'), { code: 'auth' });
    assert.equal(g.hasToken(), false);
  });
  test('being offline does not sign anyone out', async () => {
    answer = () => ({ accessToken: 't4' });
    await signIn({ after: '' });
    sessionStorage.setItem('hesab.g.tokenExp', '0');
    answer = () => { throw new Error('7: network error'); };
    await assert.rejects(g.listPeople('a'), { code: 'network' });
    assert.equal(g.hasToken(), true);
  });
  test('links sent to others point to the website', () => {
    assert.equal(g.joinLink('abc', 'writer'), native.SITE + '?join=abc');
  });
  test('the account proof is tied to a one-time code', async () => {
    answer = (m, o) => (m === 'signIn' ? { idToken: jwt({ nonce: o.nonce }) } : {});
    const p = await native.identity('id');
    const sent = asked.find(([m]) => m === 'signIn')[1].nonce;
    assert.match(sent, /^[0-9a-f]{64}$/);
    assert.ok(p.nonce && p.nonce !== sent);
    answer = () => ({ idToken: jwt({}) }); // iPhone: our code isn't in it
    assert.equal((await native.identity('id')).nonce, undefined);
  });
});
