import assert from 'node:assert/strict';
import test from 'node:test';
import { handleGithubWebhook, handleSalesforceSync, processGithubDeliveries } from '../cloudflare/issue-sync.mjs';
import historyWorker from '../cloudflare/history-worker.mjs';

const secret = 'test-webhook-secret';
const workerToken = 'test-worker-token';
const updatedAt = '2026-12-01T10:00:00Z';

class FakeDatabase {
  constructor(deliveries = []) {
    this.deliveries = deliveries;
    this.creations = [];
    this.statements = [];
  }

  prepare(query) {
    const database = this;
    return {
      bind(...values) {
        return {
          async run() {
            database.statements.push({ query, values });
            if (query.includes('INSERT OR IGNORE INTO issue_sync_deliveries')) {
              if (!database.deliveries.some((item) => item.delivery_id === values[0])) {
                database.deliveries.push({
                  delivery_id: values[0], payload: values[1], received_at: values[2],
                  attempt_count: 0, next_attempt_at: values[3], processed_at: null,
                });
              }
            } else if (query.includes('INSERT INTO issue_sync_creations')) {
              database.creations.push({ salesforce_id: values[0], issue_number: values[1], issue_url: values[2] });
            } else if (query.includes('SET processed_at')) {
              const row = database.deliveries.find((item) => item.delivery_id === values[2]);
              Object.assign(row, { processed_at: values[0], attempt_count: values[1] });
            } else if (query.includes('SET attempt_count')) {
              const row = database.deliveries.find((item) => item.delivery_id === values[3]);
              Object.assign(row, { attempt_count: values[0], next_attempt_at: values[1], last_error: values[2] });
            }
            return { success: true };
          },
          async first() {
            if (query.includes('SELECT issue_number FROM issue_sync_creations')) {
              return database.creations.find((item) => item.salesforce_id === values[0]) || null;
            }
            if (query.includes('SELECT salesforce_id FROM issue_sync_creations')) {
              return database.creations.find((item) => item.issue_number === values[0]) || null;
            }
            return null;
          },
          async all() {
            return { results: database.deliveries.filter((item) => !item.processed_at).slice(0, values[1]) };
          },
        };
      },
    };
  }
}

async function webhookSignature(body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, body));
  return `sha256=${Buffer.from(signature).toString('hex')}`;
}

async function appCredentials() {
  const pair = await crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  }, true, ['sign', 'verify']);
  const encoded = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  return `-----BEGIN PRIVATE KEY-----\n${encoded.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
}

function installGithubMock(t, handler) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => { globalThis.fetch = originalFetch; });
}

test('verifies GitHub webhook signatures and queues issue events idempotently', async () => {
  const database = new FakeDatabase();
  const payload = {
    action: 'opened',
    repository: { full_name: 'angleton/ErAudio' },
    issue: { number: 12, title: 'Issue', body: 'Body', state: 'open', labels: [], html_url: 'https://github.com/angleton/ErAudio/issues/12' },
  };
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const signature = await webhookSignature(body);
  const createRequest = () => new Request('https://worker.example/github-webhook', {
    method: 'POST',
    headers: {
      'X-GitHub-Event': 'issues',
      'X-GitHub-Delivery': '00000000-0000-4000-8000-000000000001',
      'X-Hub-Signature-256': signature,
    },
    body,
  });
  const env = { GITHUB_WEBHOOK_SECRET: secret, HISTORY_DB: database };

  const accepted = await handleGithubWebhook(createRequest(), env);
  assert.equal(accepted.status, 202);
  assert.equal(database.deliveries.length, 1);
  const duplicate = await handleGithubWebhook(createRequest(), env);
  assert.equal(duplicate.status, 202);
  assert.equal(database.deliveries.length, 1);

  const invalid = await handleGithubWebhook(new Request('https://worker.example/github-webhook', {
    method: 'POST',
    headers: { 'X-GitHub-Event': 'issues', 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` },
    body,
  }), env);
  assert.equal(invalid.status, 401);
});

test('keeps issue sync endpoints and scheduled processing disabled until explicitly enabled', async () => {
  for (const path of ['/github-webhook', '/salesforce-sync']) {
    const response = await historyWorker.fetch(new Request(`https://worker.example${path}`, { method: 'POST' }), {});
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Issue sync is not enabled.' });
  }
  await historyWorker.scheduled({}, {});
});

test('retries queued GitHub changes through Salesforce external-ID upsert', async (t) => {
  const privateKey = await appCredentials();
  const database = new FakeDatabase([{
    delivery_id: 'delivery-1',
    payload: JSON.stringify({
      action: 'edited',
      issue: {
        number: 12, title: 'From GitHub', body: 'Updated body', state: 'closed',
        labels: [{ name: 'bug' }], html_url: 'https://github.com/angleton/ErAudio/issues/12',
        created_at: updatedAt, updated_at: '2026-12-02T10:00:00Z', closed_at: '2026-12-02T10:00:00Z',
      },
    }),
    received_at: Math.floor(Date.now() / 1000),
    attempt_count: 0,
    next_attempt_at: 0,
    processed_at: null,
  }]);
  const calls = [];
  installGithubMock(t, async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/app/installations/')) return Response.json({ token: 'github-install-token' });
    if (String(url).endsWith('/repos/angleton/ErAudio/issues/12')) {
      assert.equal(options.headers.Authorization, 'Bearer github-install-token');
      return Response.json({
        number: 12, title: 'From GitHub', body: 'Updated body', state: 'closed',
        labels: [{ name: 'bug' }], html_url: 'https://github.com/angleton/ErAudio/issues/12',
        created_at: updatedAt, updated_at: '2026-12-02T10:00:00Z', closed_at: '2026-12-02T10:00:00Z',
      });
    }
    if (String(url).endsWith('/services/oauth2/token')) {
      return Response.json({ access_token: 'salesforce-token', instance_url: 'https://org.example.salesforce.com' });
    }
    assert.equal(options.headers.Authorization, 'Bearer salesforce-token');
    assert.equal(options.method, 'PATCH');
    assert.match(String(url), /GitHub_Key__c\/angleton%2FErAudio%2312$/);
    return new Response(null, { status: 204 });
  });

  await processGithubDeliveries({
    ...databaseEnv(database),
    GITHUB_APP_ID: '123',
    GITHUB_INSTALLATION_ID: '456',
    GITHUB_PRIVATE_KEY: privateKey,
  }, 10);
  assert.equal(database.deliveries[0].processed_at !== null, true);
  const patch = calls.find(({ options }) => options.method === 'PATCH');
  assert.deepEqual(JSON.parse(patch.options.body), {
    Title__c: 'From GitHub',
    Body__c: 'Updated body',
    Status__c: 'Closed',
    Labels__c: '["bug"]',
    GitHub_Key__c: 'angleton/ErAudio#12',
    GitHub_URL__c: 'https://github.com/angleton/ErAudio/issues/12',
    GitHub_Created__c: updatedAt,
    GitHub_Updated__c: '2026-12-02T10:00:00Z',
    GitHub_Closed__c: '2026-12-02T10:00:00Z',
    Sync_Status__c: 'Synced',
    Sync_Error__c: null,
  });
});

test('sends Salesforce edits to GitHub and rejects stale versions', async (t) => {
  const privateKey = await appCredentials();
  const database = new FakeDatabase();
  const calls = [];
  const current = {
    number: 12, title: 'Current', body: 'Current body', state: 'open', labels: [],
    html_url: 'https://github.com/angleton/ErAudio/issues/12',
    created_at: updatedAt, updated_at: updatedAt, closed_at: null,
  };
  installGithubMock(t, async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/app/installations/')) return Response.json({ token: 'github-install-token' });
    assert.equal(options.headers.Authorization, 'Bearer github-install-token');
    if (options.method === 'PATCH') {
      return Response.json({ ...current, title: 'From Salesforce', body: 'New body', state: 'closed' });
    }
    return Response.json(current);
  });
  const env = {
    HISTORY_DB: database,
    SF_TO_WORKER_TOKEN: workerToken,
    GITHUB_APP_ID: '123',
    GITHUB_INSTALLATION_ID: '456',
    GITHUB_PRIVATE_KEY: privateKey,
  };
  const request = (expectedUpdatedAt) => new Request('https://worker.example/salesforce-sync', {
    method: 'POST',
    headers: { 'X-ErAudio-Sync-Token': workerToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      salesforceId: 'a01000000000001AAA',
      githubKey: 'angleton/ErAudio#12',
      title: 'From Salesforce',
      body: 'New body',
      status: 'Closed',
      expectedUpdatedAt,
    }),
  });

  const success = await handleSalesforceSync(request(updatedAt), env);
  assert.equal(success.status, 200);
  assert.equal((await success.json()).issue.state, 'closed');
  assert.equal(calls.filter(({ options }) => options.method === 'PATCH').length, 1);

  calls.length = 0;
  const conflict = await handleSalesforceSync(request('2026-11-30T10:00:00Z'), env);
  assert.equal(conflict.status, 409);
  assert.equal(calls.some(({ options }) => options.method === 'PATCH'), false);

  const unauthorized = await handleSalesforceSync(new Request('https://worker.example/salesforce-sync', {
    method: 'POST',
    headers: { 'X-ErAudio-Sync-Token': 'wrong', 'Content-Type': 'application/json' },
    body: '{}',
  }), env);
  assert.equal(unauthorized.status, 401);
});

test('creates GitHub issues for Salesforce-only records without duplicating mapped creates', async (t) => {
  const privateKey = await appCredentials();
  const database = new FakeDatabase();
  const calls = [];
  const issue = {
    number: 73, title: 'From Salesforce', body: 'New issue body', state: 'open', labels: [],
    html_url: 'https://github.com/angleton/ErAudio/issues/73',
    created_at: updatedAt, updated_at: updatedAt, closed_at: null,
  };
  installGithubMock(t, async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/app/installations/')) return Response.json({ token: 'github-install-token' });
    assert.equal(options.headers.Authorization, 'Bearer github-install-token');
    if (String(url).endsWith('/repos/angleton/ErAudio/issues') && options.method === 'POST') {
      return Response.json(issue, { status: 201 });
    }
    if (options.method === 'PATCH') return Response.json({ ...issue, state: 'open' });
    return Response.json(issue);
  });
  const env = {
    HISTORY_DB: database,
    SF_TO_WORKER_TOKEN: workerToken,
    GITHUB_APP_ID: '123',
    GITHUB_INSTALLATION_ID: '456',
    GITHUB_PRIVATE_KEY: privateKey,
  };
  const request = () => new Request('https://worker.example/salesforce-sync', {
    method: 'POST',
    headers: { 'X-ErAudio-Sync-Token': workerToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      salesforceId: 'a01000000000002AAA',
      githubKey: '',
      title: 'From Salesforce',
      body: 'New issue body',
      status: 'Open',
      expectedUpdatedAt: null,
    }),
  });

  assert.equal((await handleSalesforceSync(request(), env)).status, 200);
  assert.equal((await handleSalesforceSync(request(), env)).status, 200);
  assert.equal(calls.filter(({ url, options }) => url.endsWith('/repos/angleton/ErAudio/issues') && options.method === 'POST').length, 1);
  assert.deepEqual(database.creations.map(({ salesforce_id, issue_number }) => [salesforce_id, issue_number]),
    [['a01000000000002AAA', 73]]);
});

function databaseEnv(database) {
  return {
    HISTORY_DB: database,
    SF_LOGIN_URL: 'https://login.salesforce.com',
    SF_INSTANCE_URL: 'https://org.example.salesforce.com',
    SF_CLIENT_ID: 'client-id',
    SF_CLIENT_SECRET: 'client-secret',
  };
}
