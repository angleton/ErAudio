import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import worker from '../cloudflare/history-worker.mjs';
import { audience, jwk, token, testDatabase } from './history-fixture.mjs';

const origin = 'http://localhost:8000';
const endpoint = 'http://localhost:8787';
const voteIssues = '4,5,17';
const accountHash = (sub) => createHash('sha256').update(sub).digest('hex');

const makeEnv = (db, extra = {}) => ({
  APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db, VOTE_ISSUES: voteIssues, ...extra,
});

const get = (env, query = '', headers = {}) => worker.fetch(new Request(`${endpoint}/issue-votes${query}`, {
  headers: { Origin: origin, ...headers },
}), env);

const vote = (env, body, headers = {}) => worker.fetch(new Request(`${endpoint}/issue-votes`, {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
}), env);

const githubSession = (env, body) => worker.fetch(new Request(`${endpoint}/github-session`, {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}), env);

function mockIdentityProviders(t, overrides = {}) {
  t.mock.method(globalThis, 'fetch', (url) => {
    const address = String(url);
    if (address === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    if (address.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
      return Response.json(overrides.tokeninfo
        ?? { aud: audience, scope: 'openid https://www.googleapis.com/auth/youtube.readonly' });
    }
    if (address === 'https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true') {
      return Response.json(overrides.channels ?? { items: [{ id: 'UC-channel-one', snippet: { title: 'Channel One' } }] });
    }
    if (address === 'https://github.com/login/oauth/access_token') {
      return Response.json(overrides.githubToken ?? { access_token: 'gh-access' });
    }
    if (address === 'https://api.github.com/user') {
      return Response.json(overrides.githubUser ?? { id: 77, login: 'octocat' });
    }
    throw new Error(`Unexpected fetch: ${address}`);
  });
}

test('counts anonymous votes with weight one and toggles a voter\'s vote', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = makeEnv(db);
  const voter = crypto.randomUUID();
  const other = crypto.randomUUID();

  const empty = await get(env);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { counts: { 4: 0, 5: 0, 17: 0 } });

  const first = await vote(env, { issue: 5, voter });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { issue: 5, count: 1, voted: true, weight: 1 });
  assert.deepEqual(await (await vote(env, { issue: 5, voter: other })).json(),
    { issue: 5, count: 2, voted: true, weight: 1 });
  assert.deepEqual(await (await vote(env, { issue: 4, voter })).json(),
    { issue: 4, count: 1, voted: true, weight: 1 });

  const counted = await get(env, `?voter=${voter}`);
  assert.deepEqual(await counted.json(), { counts: { 4: 1, 5: 2, 17: 0 }, voted: [4, 5] });

  const removed = await vote(env, { issue: 5, voter });
  assert.deepEqual(await removed.json(), { issue: 5, count: 1, voted: false, weight: 1 });
  assert.deepEqual(await (await get(env, `?voter=${voter}`)).json(),
    { counts: { 4: 1, 5: 1, 17: 0 }, voted: [4] });
});

test('weights votes by verified accounts, upgrades in place, and logs identities', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  mockIdentityProviders(t);
  const env = makeEnv(db, { GITHUB_OAUTH_CLIENT_ID: 'gh-client', GITHUB_OAUTH_CLIENT_SECRET: 'gh-secret' });
  const voter = crypto.randomUUID();
  const google = token('10000001', { email: 'voter@example.com', email_verified: true, name: 'Voter One' });

  const session = await githubSession(env, { code: 'auth-code' });
  assert.equal(session.status, 201);
  const { token: sessionToken, login } = await session.json();
  assert.equal(login, 'octocat');

  // An anonymous vote is upgraded in place by voting again with all three accounts.
  assert.deepEqual(await (await vote(env, { issue: 5, voter })).json(),
    { issue: 5, count: 1, voted: true, weight: 1 });
  const boosted = await vote(env, { issue: 5, voter, google, youtube: 'yt-access', githubSession: sessionToken });
  assert.deepEqual(await boosted.json(), { issue: 5, count: 10, voted: true, weight: 10 });

  // A single account adds three to the base weight.
  assert.deepEqual(await (await vote(env, { issue: 4, voter, google })).json(),
    { issue: 4, count: 4, voted: true, weight: 4 });

  // A repeated identical vote toggles off.
  assert.deepEqual(await (await vote(env, { issue: 4, voter, google })).json(),
    { issue: 4, count: 0, voted: false, weight: 4 });

  // Verified votes record who voted, so participation can be attributed and aggregated.
  const { results: rows } = await db.prepare(`SELECT voter, google_account, google_email, google_name,
    github_id, github_login, youtube_channel, youtube_title, weight
    FROM issue_votes WHERE issue_number = 5`).bind().run();
  assert.deepEqual(rows.map((row) => ({ ...row })), [{
    voter, google_account: accountHash('10000001'), google_email: 'voter@example.com',
    google_name: 'Voter One', github_id: 77, github_login: 'octocat',
    youtube_channel: 'UC-channel-one', youtube_title: 'Channel One', weight: 10,
  }]);
  const { results: log } = await db.prepare(`SELECT issue_number, action, google_email, google_name,
    github_id, github_login, youtube_channel, youtube_title, weight FROM issue_vote_log ORDER BY id`).bind().run();
  assert.deepEqual(log.map((row) => ({ ...row })), [
    { issue_number: 5, action: 'vote', google_email: null, google_name: null, github_id: null,
      github_login: null, youtube_channel: null, youtube_title: null, weight: 1 },
    { issue_number: 5, action: 'vote', google_email: 'voter@example.com', google_name: 'Voter One',
      github_id: 77, github_login: 'octocat', youtube_channel: 'UC-channel-one',
      youtube_title: 'Channel One', weight: 10 },
    { issue_number: 4, action: 'vote', google_email: 'voter@example.com', google_name: 'Voter One',
      github_id: null, github_login: null, youtube_channel: null, youtube_title: null, weight: 4 },
    { issue_number: 4, action: 'unvote', google_email: 'voter@example.com', google_name: 'Voter One',
      github_id: null, github_login: null, youtube_channel: null, youtube_title: null, weight: 4 },
  ]);
});

test('deduplicates votes from the same account across browsers', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  mockIdentityProviders(t);
  const env = makeEnv(db);
  const google = token('10000001');
  const browserA = crypto.randomUUID();
  const browserB = crypto.randomUUID();

  assert.deepEqual(await (await vote(env, { issue: 5, voter: browserA, google })).json(),
    { issue: 5, count: 4, voted: true, weight: 4 });
  // The same Google account in another browser moves the vote instead of doubling it.
  assert.deepEqual(await (await vote(env, { issue: 5, voter: browserB, google })).json(),
    { issue: 5, count: 4, voted: true, weight: 4 });
  assert.deepEqual(await (await get(env, `?voter=${browserB}`)).json(),
    { counts: { 4: 0, 5: 4, 17: 0 }, voted: [5] });
  assert.deepEqual(await (await get(env, `?voter=${browserA}`)).json(),
    { counts: { 4: 0, 5: 4, 17: 0 }, voted: [] });
});

test('rejects unverifiable credentials and unconfigured GitHub sign-in', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  mockIdentityProviders(t, { tokeninfo: { aud: 'someone-else', scope: 'openid' } });
  const env = makeEnv(db, { GITHUB_OAUTH_CLIENT_ID: 'gh-client', GITHUB_OAUTH_CLIENT_SECRET: 'gh-secret' });
  const voter = crypto.randomUUID();

  assert.equal((await vote(env, { issue: 5, voter, google: token('10000001', { aud: 'wrong' }) })).status, 401);
  assert.equal((await vote(env, { issue: 5, voter, youtube: 'yt-access' })).status, 401);
  assert.equal((await vote(env, { issue: 5, voter, githubSession: 'unknown-session' })).status, 401);
  assert.equal((await githubSession(makeEnv(db), { code: 'auth-code' })).status, 503);
  assert.equal((await githubSession(env, { code: '' })).status, 400);
  assert.deepEqual(await (await get(env)).json(), { counts: { 4: 0, 5: 0, 17: 0 } });
});

test('rejects invalid votes and requires an allowed origin and configured allowlist', async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = makeEnv(db);
  const voter = crypto.randomUUID();

  assert.equal((await get(env, '', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await get(makeEnv(db, { VOTE_ISSUES: '' }))).status, 503);
  assert.equal((await get(makeEnv(db, { VOTE_ISSUES: 'abc, -1' }))).status, 503);
  assert.equal((await get(env, '?voter=not-a-uuid')).status, 400);

  assert.equal((await vote(env, { issue: 99, voter })).status, 400);
  assert.equal((await vote(env, { issue: '5', voter })).status, 400);
  assert.equal((await vote(env, { issue: 5, voter: 'not-a-uuid' })).status, 400);
  assert.equal((await vote(env, { issue: 5, voter, google: 42 })).status, 400);
  assert.equal((await vote(env, { issue: 5, voter }, { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await vote(env, 'not json')).status, 400);
  assert.equal((await vote(env, { issue: 5, voter, padding: 'x'.repeat(12000) })).status, 413);
  assert.equal((await worker.fetch(new Request(`${endpoint}/issue-votes`, {
    method: 'DELETE', headers: { Origin: origin },
  }), env)).status, 404);
  assert.deepEqual(await (await get(env)).json(), { counts: { 4: 0, 5: 0, 17: 0 } });
});
