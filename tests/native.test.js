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
  test('a sheet from elsewhere is confirmed on the website, for the app', () => {
    assert.equal(g.confirmLink('abc'), native.SITE + '?join=abc&app=1');
  });
  test('the app only ever asks for the narrow permission', async () => {
    answer = () => ({ accessToken: 't5' });
    await signIn({ after: 'join', sheets: true });
    assert.deepEqual(asked.find(([m]) => m === 'authorize')[1].scopes, [g.GOOGLE.scope]);
    assert.equal(asked.find(([m]) => m === 'initialize')?.[1].clientId ?? native.CLIENT_ID, native.CLIENT_ID);
  });
  test('a budget moves into a new sheet in one request, with separate ids', async () => {
    answer = () => ({ accessToken: 't6' });
    await signIn({ after: '' });
    const writes = [];
    globalThis.fetch = async (url, o = {}) => {
      if (o.method === 'POST') { writes.push(JSON.parse(o.body).values); return new Response('{}'); }
      return new Response(JSON.stringify(/Categories/.test(url) ? { values: [['Food', 'Expense', 'Variable']] }
        : { properties: { title: 'Hesab' }, sheets: ['Ledger', 'Categories', 'Budget'].map((title, sheetId) => ({ properties: { title, sheetId } })) }));
    };
    const entries = Array.from({ length: 150 }, (_, i) => ({ date: '2026-12-01', amount: i + 1, category: 'Food', note: '' }));
    await new g.SheetsClient({ id: 'x', name: 'x' }).addMany(entries);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].length, 150);
    assert.equal(new Set(writes[0].map((r) => r[0])).size, 150);
    assert.deepEqual(writes[0][4].slice(2, 6), [5, 'Expense', 'Variable', 'Food']);
  });
  test('the account proof is tied to a one-time code', async () => {
    answer = (m, o) => (m === 'signIn' ? { idToken: jwt({ nonce: o.nonce }) } : {});
    const p = await native.identity();
    const sent = asked.find(([m]) => m === 'signIn')[1].nonce;
    assert.match(sent, /^[0-9a-f]{64}$/);
    assert.ok(p.nonce && p.nonce !== sent);
    answer = () => ({ idToken: jwt({}) }); // iPhone: our code isn't in it
    assert.equal((await native.identity()).nonce, undefined);
  });
});

describe('saving a file', () => {
  const file = ['hesab-backup.json', '{"note":"نان 🍞"}', 'application/json'];
  let saveFile;
  before(async () => { ({ saveFile } = await import('../data.js')); });
  test('the Android app opens the phone’s own save screen with the whole file', async (t) => {
    globalThis.Capacitor.getPlatform = () => 'android';
    t.after(() => { delete globalThis.Capacitor.getPlatform; });
    answer = () => ({ saved: true });
    assert.equal(await saveFile(...file), true);
    assert.deepEqual(asked, [['save', { name: file[0], text: file[1], mime: file[2] }]]);
    answer = () => ({ saved: false }); // closed without choosing a place
    assert.equal(await saveFile(...file), false);
    answer = () => { throw new Error('The file was not saved'); };
    await assert.rejects(saveFile(...file));
  });
  test('the iPhone app keeps the share sheet', async (t) => {
    globalThis.Capacitor.getPlatform = () => 'ios';
    const shared = [];
    const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'iPhone', canShare: () => true, share: async (d) => shared.push(d.files[0].name) } });
    t.after(() => { delete globalThis.Capacitor.getPlatform; Object.defineProperty(globalThis, 'navigator', real); });
    assert.equal(await saveFile(...file), true);
    assert.deepEqual([shared, asked], [[file[0]], []]);
  });
});
