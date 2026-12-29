import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789-abcd';
let g;
before(async () => {
  globalThis.location = { origin: 'https://example.test', pathname: '/hesab/index.html' };
  g = await import('../google.js');
});

describe('invitation links', () => {
  test('a join link, alone or inside a message', () => {
    assert.deepEqual(g.parseInvite(`https://example.test/hesab/?join=${ID}`), { id: ID, view: false });
    assert.deepEqual(g.parseInvite(`Join our budget\nhttps://example.test/hesab/?join=${ID}&view=1`), { id: ID, view: true });
  });
  test('a Google Sheets link or bare id', () => {
    assert.deepEqual(g.parseInvite(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`), { id: ID, view: false });
    assert.deepEqual(g.parseInvite(ID), { id: ID, view: false });
  });
  test('anything else is refused', () => {
    for (const s of ['', null, 'hello', 'https://example.com/']) assert.equal(g.parseInvite(s), null);
  });
});

describe('Google sign-in address', () => {
  test('joining asks for that one sheet and only the narrow permission', () => {
    const p = g.authParams({ pick: true, file: ID, state: 's', hint: 'me@example.com' });
    assert.equal(p.get('scope'), g.GOOGLE.scope);
    assert.equal(p.get('trigger_onepick'), 'true');
    assert.equal(p.get('file_ids'), ID);
    assert.match(p.get('prompt'), /consent/);
    assert.equal(p.has('include_granted_scopes'), false);
    assert.equal(p.has('login_hint'), false);
  });
  test('a sheet confirmed for the store app is granted to the app\'s own Google project', async () => {
    const { CLIENT_ID } = await import('../native.js');
    const p = g.authParams({ pick: true, file: ID, state: 's', forApp: true });
    assert.equal(p.get('client_id'), CLIENT_ID);
    assert.equal(p.get('scope'), g.GOOGLE.scope);
    assert.equal(g.authParams({ pick: true, file: ID, state: 's' }).get('client_id'), g.GOOGLE.clientId);
  });
  test('renewing goes straight to the same account', () => {
    const p = g.authParams({ silent: true, state: 's', hint: 'me@example.com' });
    assert.equal(p.get('prompt'), 'none');
    assert.equal(p.get('login_hint'), 'me@example.com');
  });
});
