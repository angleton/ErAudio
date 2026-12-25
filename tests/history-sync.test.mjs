import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../cloudflare/history-worker.mjs';
import client from '../history-sync.js';
import history from '../history.js';
import { audience, jwk, token, testDatabase } from './history-fixture.mjs';

const origin = 'http://localhost:8000';
const endpoint = 'http://localhost:8787';
const videoId = 'abcdefghijk';

test('local-file history syncs across devices while older clients receive only YouTube records', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = { APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db };
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    const request = new Request(url, init);
    request.headers.set('Origin', origin);
    return worker.fetch(request, env);
  });
  const credential = token('10000001');
  const first = new client.HistorySync(endpoint, credential, crypto.randomUUID());
  const second = new client.HistorySync(endpoint, credential, crypto.randomUUID());
  const fileId = `file_${'A'.repeat(43)}`;
  await first.pull(await first.state());
  await first.upload({
    videos: [{ videoId: fileId, title: 'Test tone.mp3', source: 'mp3', duration: 12,
      chapters: [], timestamps: [], plays: 1, lastPlayed: 100 }],
    spans: Array.from({ length: 101 }, (_, index) =>
      ({ videoId: fileId, start: index, end: index + 10, playedAt: index + 100 })),
  });
  await first.upload({
    videos: [{ videoId, title: 'YouTube video', duration: 60, chapters: [], timestamps: [], plays: 1, lastPlayed: 300 }],
    spans: [{ videoId, start: 0, end: 10, playedAt: 300 }],
  });
  await second.pull(await second.state());
  const combined = client.combine(second.rows, { videos: [], spans: [] }, second.device);
  assert.equal(combined.videos.find((entry) => entry.videoId === fileId).source, 'mp3');
  assert.equal(combined.spans.filter((entry) => entry.videoId === fileId).length, 101);
  assert.ok(combined.videos.some((entry) => entry.videoId === videoId));

  const state = await first.state();
  let cursor = [0, Number.MAX_SAFE_INTEGER];
  const legacyRows = [];
  let pages = 0;
  do {
    const [from, id] = cursor;
    const page = await first.request(`/rows?epoch=${state.epoch}&from=${from}&until=${state.revision}&id=${id}`);
    legacyRows.push(...page.rows);
    cursor = page.next;
    pages++;
  } while (cursor);
  assert.ok(pages > 1, 'filtered pages retain their pagination cursor');
  assert.ok(legacyRows.length > 0);
  assert.ok(legacyRows.every((row) => row.data.videoId === videoId));

  const invalid = { videoId: fileId, title: 'bad', source: 'youtube', duration: 1,
    chapters: [], timestamps: [], plays: 0, lastPlayed: 1 };
  await assert.rejects(first.upload({ videos: [invalid], spans: [] }), { status: 400 });
  await assert.rejects(first.upload({
    videos: [{ ...invalid, source: 'mp3', title: 'C:\\private\\tone.mp3' }], spans: [],
  }), { status: 400 });
  await assert.rejects(first.request(`/rows?epoch=${state.epoch}`, 'DELETE'), { status: 409 });
  await second.pull(await second.state());
  assert.ok(client.combine(second.rows, { videos: [], spans: [] }, second.device)
    .videos.some((entry) => entry.videoId === fileId), 'old clients cannot delete unseen local-file history');
  await first.clear();
  await second.pull(await second.state());
  assert.equal(second.rows.size, 0, 'an informed current client can clear all history');
});

test('an older history service still receives YouTube data and reports unsupported local files', async () => {
  const sync = new client.HistorySync(endpoint, 'test', crypto.randomUUID());
  sync.epoch = 0;
  sync.localFiles = false;
  const uploaded = [];
  sync.request = async (_path, method, body) => {
    assert.equal(method, 'POST');
    uploaded.push(...JSON.parse(body).rows);
    return { revision: 1 };
  };
  await assert.rejects(sync.upload({
    videos: [],
    spans: [
      { videoId, start: 0, end: 10, playedAt: 100 },
      { videoId: `file_${'A'.repeat(43)}`, start: 0, end: 10, playedAt: 100 },
    ],
  }), /local-file history.*cannot sync/i);
  assert.deepEqual(uploaded.map((row) => row.data.videoId), [videoId]);
});

test('exchanges Google codes for verified identity and only returns access tokens with YouTube permission', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = { APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, GOOGLE_CLIENT_SECRET: 'test-secret', HISTORY_DB: db };
  let tokenReply = { id_token: token('10000001'), access_token: 'youtube-token',
    scope: 'openid email https://www.googleapis.com/auth/youtube.readonly', refresh_token: 'never-return' };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    assert.equal(init.body.get('redirect_uri'), origin);
    assert.equal(init.body.get('client_id'), audience);
    assert.equal(init.body.get('client_secret'), 'test-secret');
    assert.equal(init.body.get('code'), 'one-time-code');
    calls++;
    return Response.json(tokenReply);
  });
  const request = (headers = {}, body = JSON.stringify({ code: 'one-time-code' })) => new Request(`${endpoint}/google-code`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
      'X-Requested-With': 'XmlHttpRequest', ...headers }, body,
  });
  assert.equal((await worker.fetch(request({ Origin: 'https://other.example' }), env)).status, 403);
  assert.equal((await worker.fetch(request({ 'X-Requested-With': '' }), env)).status, 400);
  assert.equal((await worker.fetch(request({}, JSON.stringify({ code: 'x'.repeat(9000) })), env)).status, 413);
  assert.equal(calls, 0);
  const response = await worker.fetch(request(), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { credential: tokenReply.id_token, accessToken: 'youtube-token' });
  tokenReply = { ...tokenReply, scope: 'openid email' };
  const partial = await worker.fetch(request(), env);
  assert.equal(partial.status, 200);
  assert.deepEqual(await partial.json(), { credential: tokenReply.id_token, accessToken: null });
  tokenReply = { ...tokenReply, scope: 'openid https://www.googleapis.com/auth/youtube.readonly',
    id_token: token('10000001', { aud: 'wrong' }) };
  assert.equal((await worker.fetch(request(), env)).status, 401);
  tokenReply.id_token = token('10000001', { aud: 'desktop.apps.googleusercontent.com' });
  assert.equal((await worker.fetch(request(), {
    ...env, GOOGLE_DESKTOP_CLIENT_ID: 'desktop.apps.googleusercontent.com',
  })).status, 401);
  assert.equal((await worker.fetch(request(), { ...env, GOOGLE_CLIENT_SECRET: '' })).status, 503);
});

test('desktop authorization exchanges and refreshes only validated Google credentials', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const desktopOrigin = 'https://tauri.localhost';
  const desktopAudience = 'desktop.apps.googleusercontent.com';
  const nonce = 'n'.repeat(43);
  const verifier = 'v'.repeat(64);
  const redirectUri = 'http://127.0.0.1:49152/oauth/callback';
  const env = { APP_ORIGINS: `${origin},${desktopOrigin}`, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db,
    GOOGLE_DESKTOP_CLIENT_ID: desktopAudience, GOOGLE_DESKTOP_CLIENT_SECRET: 'desktop-test-secret' };
  let tokenReply = { id_token: token('10000001', { aud: desktopAudience, nonce }),
    access_token: 'desktop-access', refresh_token: 'desktop-refresh',
    scope: 'openid email https://www.googleapis.com/auth/youtube.readonly' };
  const calls = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    calls.push(init.body);
    return Response.json(tokenReply);
  });
  const exchange = { code: 'one-time-code', verifier, nonce, redirectUri };
  const request = (path, body, requestOrigin = desktopOrigin) => new Request(`${endpoint}${path}`, {
    method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json',
      'X-Requested-With': 'XmlHttpRequest' }, body: JSON.stringify(body),
  });
  for (const invalid of [
    { ...exchange, verifier: 'too-short' },
    { ...exchange, redirectUri: 'http://localhost:49152/oauth/callback' },
    { ...exchange, redirectUri: 'http://127.0.0.1:49152/other' },
    { ...exchange, redirectUri: 'http://127.0.0.1:49152/oauth/callback?extra=1' },
    { ...exchange, nonce: '' },
  ]) {
    assert.equal((await worker.fetch(request('/desktop-google-code', invalid), env)).status, 400);
  }
  assert.equal((await worker.fetch(request('/desktop-google-code', exchange, origin), env)).status, 403);
  assert.equal((await worker.fetch(request('/desktop-google-code', exchange), {
    ...env, GOOGLE_DESKTOP_CLIENT_SECRET: '',
  })).status, 503);
  assert.equal(calls.length, 0);

  const response = await worker.fetch(request('/desktop-google-code', exchange), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), {
    credential: tokenReply.id_token, accessToken: 'desktop-access', refreshToken: 'desktop-refresh',
  });
  assert.equal(calls[0].get('client_id'), desktopAudience);
  assert.equal(calls[0].get('client_secret'), 'desktop-test-secret');
  assert.equal(calls[0].get('code_verifier'), verifier);
  assert.equal(calls[0].get('redirect_uri'), redirectUri);
  assert.equal(calls[0].get('grant_type'), 'authorization_code');

  tokenReply = { ...tokenReply, id_token: token('10000001', { aud: desktopAudience, nonce: 'different' }) };
  assert.equal((await worker.fetch(request('/desktop-google-code', exchange), env)).status, 401);
  tokenReply = { id_token: token('10000001', { aud: desktopAudience }),
    access_token: 'new-access', scope: 'openid email' };
  const refreshed = await worker.fetch(request('/desktop-google-refresh', { refreshToken: 'desktop-refresh' }), env);
  assert.equal(refreshed.status, 200);
  assert.deepEqual(await refreshed.json(), {
    credential: tokenReply.id_token, accessToken: null, refreshToken: null,
  });
  assert.equal(calls.at(-1).get('grant_type'), 'refresh_token');
  assert.equal(calls.at(-1).get('refresh_token'), 'desktop-refresh');
  tokenReply.id_token = token('10000001', { aud: audience });
  assert.equal((await worker.fetch(request('/desktop-google-refresh', { refreshToken: 'desktop-refresh' }), env)).status, 401);
});

test('history accepts only an explicitly configured desktop client alongside the web client', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const desktopAudience = 'desktop.apps.googleusercontent.com';
  const env = { APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db };
  let activeConfig = env;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    const request = new Request(url, init);
    request.headers.set('Origin', origin);
    return worker.fetch(request, activeConfig);
  });
  const state = (credential, config) => worker.fetch(new Request(`${endpoint}/state`, {
    headers: { Origin: origin, Authorization: `Bearer ${credential}` },
  }), config);
  const desktopToken = token('10000001', { aud: desktopAudience });
  assert.equal((await state(desktopToken, env)).status, 401);
  const configured = { ...env, GOOGLE_DESKTOP_CLIENT_ID: desktopAudience };
  activeConfig = configured;
  const web = await state(token('10000001'), configured);
  const desktop = await state(desktopToken, configured);
  assert.equal(web.status, 200);
  assert.equal(desktop.status, 200);
  assert.equal((await web.json()).account, (await desktop.json()).account);
  assert.equal((await state(token('10000001', { aud: 'other.apps.googleusercontent.com' }), configured)).status, 401);

  const browser = new client.HistorySync(endpoint, token('10000001'), crypto.randomUUID());
  const desktopApp = new client.HistorySync(endpoint, desktopToken, crypto.randomUUID());
  const other = new client.HistorySync(endpoint, token('10000002', { aud: desktopAudience }), crypto.randomUUID());
  await browser.pull(await browser.state());
  await browser.upload({ videos: [], spans: [{ videoId, start: 0, end: 10, playedAt: 100 }] });
  await desktopApp.pull(await desktopApp.state());
  await desktopApp.upload({ videos: [], spans: [{ videoId, start: 0, end: 20, playedAt: 200 }] });
  await browser.pull(await browser.state());
  await desktopApp.pull(await desktopApp.state());
  await other.pull(await other.state());
  for (const device of [browser, desktopApp]) {
    const merged = client.combine(device.rows, { videos: [], spans: [] }, device.device);
    assert.equal(history.segmentStats(merged.spans, [{ start: 0, end: 60 }])[0].seconds, 30);
  }
  assert.equal(other.rows.size, 0);
});

test('pairing migration preserves existing history and can be reapplied', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(readFileSync(new URL('../cloudflare/history-schema.sql', import.meta.url), 'utf8'));
    db.prepare('INSERT INTO history_accounts (account, epoch, revision) VALUES (?, ?, ?)').run('existing', 2, 4);
    const migration = readFileSync(new URL('../cloudflare/pairing-schema.sql', import.meta.url), 'utf8');
    db.exec(migration);
    db.exec(migration);
    assert.deepEqual({ ...db.prepare('SELECT * FROM history_accounts').get() },
      { account: 'existing', epoch: 2, revision: 4 });
    assert.equal(db.prepare('SELECT count(*) AS count FROM history_paired_sessions').get().count, 0);
  } finally {
    db.close();
  }
});

test('isolates accounts, merges two browsers and rejects uploads from before a clear', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = { APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db };
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    const request = new Request(url, init);
    request.headers.set('Origin', origin);
    return worker.fetch(request, env);
  });
  const browser = (credential) => new client.HistorySync(endpoint, credential, crypto.randomUUID());
  const accountToken = token('10000001');
  const first = browser(accountToken);
  const second = browser(token('10000001'));
  const otherAccount = browser(token('10000002'));
  await assert.rejects(browser(token('10000001', { aud: 'wrong' })).state(), { status: 401 });
  await assert.rejects(browser(token('10000001', { exp: 1 })).state(), { status: 401 });
  const [claims, signature] = accountToken.split(/\.(?=[^.]+$)/);
  const forgedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  await assert.rejects(browser(`${claims}.${forgedSignature}`).state(), { status: 401 });

  const span = (start, end, playedAt) => ({ videoId, start, end, playedAt });
  const history = (spans, plays) => ({ spans, videos: [{
    videoId, title: 'Test video', duration: 2000, chapters: [], timestamps: [], plays, lastPlayed: 100 + plays,
  }] });
  const refresh = async (browser) => browser.pull(await browser.state());
  const firstHistory = history(Array.from({ length: 104 }, (_, i) => span(i, i + 10, i + 100)), 2);
  Object.assign(firstHistory.spans[0], { sessionId: crypto.randomUUID(), sessionStartedAt: 100, playedUntil: 110 });
  await refresh(first);
  await first.upload(firstHistory);
  await refresh(second);
  assert.equal(second.rows.size, 105);
  assert.equal(client.combine(second.rows, { spans: [], videos: [] }, second.device).videos[0].plays, 2);

  const secondHistory = history([span(0, 15, 100), span(1000, 1010, 1000)], 1);
  await second.upload(secondHistory);
  await refresh(first);
  const merged = client.combine(first.rows, firstHistory, first.device);
  assert.equal(merged.spans.length, 105);
  assert.equal(merged.spans.find(({ start }) => start === 0).end, 15);
  assert.equal(merged.spans.find(({ start }) => start === 0).sessionId, firstHistory.spans[0].sessionId);
  assert.equal(merged.videos[0].plays, 3);
  assert.equal(await first.upload(firstHistory), false);

  const extra = { ...span(2000, 2010, 2000), playedUntil: 2010,
    sessionId: crypto.randomUUID(), sessionStartedAt: 2000 };
  firstHistory.spans.push(extra);
  await first.pull({ ...await first.state(), periodHistory: false });
  await first.upload(firstHistory);
  await refresh(first);
  assert.equal(first.rows.get(`s:${videoId}:2000:2000`).sessionId, undefined);
  assert.equal(first.rows.get(`s:${videoId}:2000:2000`).playedUntil, undefined);
  await first.upload(firstHistory);
  await refresh(second);
  assert.equal(second.rows.get(`s:${videoId}:2000:2000`).sessionId, extra.sessionId);
  assert.equal(second.rows.get(`s:${videoId}:2000:2000`).playedUntil, 2010);
  await assert.rejects(first.request('/rows', 'POST', JSON.stringify({
    device: first.device, epoch: first.epoch, rows: [{ type: 'span', data: { ...extra, sessionId: 'invalid' } }],
  })), { status: 400 });

  await refresh(otherAccount);
  assert.notEqual((await first.state()).account, (await otherAccount.state()).account);
  assert.equal(otherAccount.rows.size, 0);
  await otherAccount.upload(history([span(1, 10, 4)], 1));
  await first.clear();
  await assert.rejects(second.upload(history([span(0, 20, 100)], 2)), { status: 409 });
  await refresh(first);
  assert.equal(first.rows.size, 0);
  await refresh(otherAccount);
  assert.equal(otherAccount.rows.size, 2);
});

test('allows only configured origins through CORS', async () => {
  const env = { APP_ORIGINS: ' https://ericangleton.com, https://audio.ericangleton.com, http://localhost:8000 ' };
  for (const origin of ['https://ericangleton.com', 'https://audio.ericangleton.com', 'http://localhost:8000']) {
    const response = await worker.fetch(new Request(`${endpoint}/state`, {
      method: 'OPTIONS',
      headers: { Origin: origin },
    }), env);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  }
  const rejected = await worker.fetch(new Request(`${endpoint}/state`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://unlisted.example' },
  }), env);
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), null);
  const desktopRequest = () => new Request(`${endpoint}/state`, {
    method: 'OPTIONS', headers: { Origin: 'https://tauri.localhost' },
  });
  assert.equal((await worker.fetch(desktopRequest(), env)).status, 403);
  const desktop = await worker.fetch(desktopRequest(), {
    ...env, APP_ORIGINS: `${env.APP_ORIGINS},https://tauri.localhost`,
  });
  assert.equal(desktop.status, 204);
  assert.equal(desktop.headers.get('Access-Control-Allow-Origin'), 'https://tauri.localhost');
});

test('phone-approved sessions are limited, expire, and cannot be reused after revocation', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = { APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db };
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    const request = new Request(url, init);
    request.headers.set('Origin', origin);
    return worker.fetch(request, env);
  });
  const phone = new client.HistorySync(endpoint, token('10000001'), crypto.randomUUID());
  const other = new client.HistorySync(endpoint, token('10000002'), crypto.randomUUID());
  const pairing = await client.createPairing();
  const shared = new client.HistorySync(endpoint, pairing.credential, crypto.randomUUID());
  await assert.rejects(shared.state(), { status: 401 });
  await assert.rejects(phone.request('/paired-sessions', 'POST', JSON.stringify({ code: 'invalid' })), { status: 400 });
  await assert.rejects(phone.request('/paired-sessions', 'POST',
    JSON.stringify({ code: `00000001-${pairing.code.split('-').slice(1).join('-')}` })), { status: 400 });
  const approved = await phone.request('/paired-sessions', 'POST', JSON.stringify({ code: pairing.code }));
  assert.ok(approved.expiresAt >= Math.floor(Date.now() / 1000) + 8 * 60 * 60 - 1);
  await assert.rejects(other.request('/paired-sessions', 'POST', JSON.stringify({ code: pairing.code })), { status: 409 });
  const state = await shared.state();
  assert.equal(state.paired, true);
  assert.equal(state.account, (await phone.state()).account);
  assert.notEqual(state.account, (await other.state()).account);
  await shared.pull(state);
  await shared.upload({ videos: [], spans: [{ videoId, start: 0, end: 10, playedAt: 100 }] });
  await phone.pull(await phone.state());
  assert.equal(phone.rows.size, 1);
  await assert.rejects(shared.clear(), { status: 403 });
  await assert.rejects(shared.request('/paired-sessions', 'POST', JSON.stringify({ code: pairing.code })), { status: 403 });
  await assert.rejects(shared.request('/paired-sessions', 'DELETE'), { status: 403 });
  await other.request('/paired-sessions', 'DELETE');
  assert.equal((await shared.state()).account, state.account);
  await shared.request('/paired-session', 'DELETE');
  await assert.rejects(shared.state(), { status: 401 });
  await assert.rejects(phone.request('/paired-sessions', 'POST', JSON.stringify({ code: pairing.code })), { status: 409 });

  const next = await client.createPairing();
  await phone.request('/paired-sessions', 'POST', JSON.stringify({ code: next.code }));
  const nextShared = new client.HistorySync(endpoint, next.credential, crypto.randomUUID());
  await phone.request('/paired-sessions', 'DELETE');
  await assert.rejects(nextShared.state(), { status: 401 });

  const last = await client.createPairing();
  await phone.request('/paired-sessions', 'POST', JSON.stringify({ code: last.code }));
  const expiring = new client.HistorySync(endpoint, last.credential, crypto.randomUUID());
  const { expiresAt } = await expiring.state();
  t.mock.method(Date, 'now', () => expiresAt * 1000);
  await assert.rejects(expiring.state(), { status: 401 });
});
