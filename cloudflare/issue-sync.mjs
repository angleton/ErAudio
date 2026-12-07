const repo = 'angleton/ErAudio';
const githubApi = 'https://api.github.com';
const salesforceApiVersion = 'v65.0';
const maxWebhookBytes = 1024 * 1024;
const maxSalesforceBodyLength = 64 * 1024;
const encoder = new TextEncoder();
let salesforceToken = null;
let salesforceTokenExpiresAt = 0;

const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store' },
});

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function decodeBase64Url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

async function readBounded(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function verifyWebhook(body, signature, secret) {
  if (!/^sha256=[0-9a-f]{64}$/i.test(signature || '') || !secret) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, body));
  return constantTimeEqual(`sha256=${bytesToHex(digest)}`, signature.toLowerCase());
}

function privateKeyFromPem(pem) {
  const content = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  return decodeBase64Url(content.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
}

async function githubAppToken(env) {
  if (!env.GITHUB_APP_ID || !env.GITHUB_INSTALLATION_ID || !env.GITHUB_PRIVATE_KEY) {
    throw new Error('GitHub App credentials are not configured.');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = base64Url(encoder.encode(JSON.stringify({ iat: now - 30, exp: now + 540, iss: env.GITHUB_APP_ID })));
  const unsigned = `${header}.${claims}`;
  const signingKey = await crypto.subtle.importKey(
    'pkcs8',
    privateKeyFromPem(env.GITHUB_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, encoder.encode(unsigned)));
  const jwt = `${unsigned}.${base64Url(signature)}`;
  const response = await fetch(`${githubApi}/app/installations/${encodeURIComponent(env.GITHUB_INSTALLATION_ID)}/access_tokens`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${jwt}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub App token request failed (${response.status}).`);
  const result = await response.json();
  if (typeof result.token !== 'string' || !result.token) throw new Error('GitHub did not return an installation token.');
  return result.token;
}

async function githubRequest(env, path, options = {}) {
  const token = await githubAppToken(env);
  const response = await fetch(`${githubApi}${path}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  const result = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.message || `GitHub request failed (${response.status}).`);
  return result;
}

function validateSalesforceConfig(env) {
  if (!env.SF_CLIENT_ID || !env.SF_CLIENT_SECRET || !env.SF_LOGIN_URL || !env.SF_INSTANCE_URL) {
    throw new Error('Salesforce integration credentials are not configured.');
  }
  const login = new URL(env.SF_LOGIN_URL);
  const instance = new URL(env.SF_INSTANCE_URL);
  if (login.protocol !== 'https:' || instance.protocol !== 'https:' || !instance.hostname.endsWith('.salesforce.com')) {
    throw new Error('Salesforce integration URLs are invalid.');
  }
  return { login, instance };
}

async function salesforceAccess(env) {
  const { login, instance } = validateSalesforceConfig(env);
  if (salesforceToken && Date.now() < salesforceTokenExpiresAt - 30000) return { instance, token: salesforceToken };
  const response = await fetch(`${login.origin}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.SF_CLIENT_ID,
      client_secret: env.SF_CLIENT_SECRET,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.instance_url !== instance.origin || typeof result.access_token !== 'string') {
    salesforceToken = null;
    throw new Error(`Salesforce authentication failed (${response.status}).`);
  }
  salesforceToken = result.access_token;
  salesforceTokenExpiresAt = Date.now() + 10 * 60 * 1000;
  return { instance, token: salesforceToken };
}

async function salesforceRequest(env, path, options = {}) {
  const { instance, token } = await salesforceAccess(env);
  const response = await fetch(`${instance.origin}/services/data/${salesforceApiVersion}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 401) {
    salesforceToken = null;
    salesforceTokenExpiresAt = 0;
  }
  const result = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const message = Array.isArray(result) ? result[0]?.message : result?.message;
    throw new Error(message || `Salesforce request failed (${response.status}).`);
  }
  return result;
}

function issueKey(number) {
  return `${repo}#${number}`;
}

function issueRecord(issue) {
  return {
    Title__c: issue.title,
    Body__c: issue.body || '',
    Status__c: issue.state === 'closed' ? 'Closed' : 'Open',
    Labels__c: JSON.stringify(issue.labels.map((label) => label.name)),
    GitHub_Key__c: issueKey(issue.number),
    GitHub_URL__c: issue.html_url,
    GitHub_Created__c: issue.created_at,
    GitHub_Updated__c: issue.updated_at,
    GitHub_Closed__c: issue.closed_at,
    Sync_Status__c: 'Synced',
    Sync_Error__c: null,
  };
}

async function saveGithubIssueToSalesforce(env, issue) {
  if (issue.pull_request || issue.repository?.full_name !== repo) return;
  const key = encodeURIComponent(issueKey(issue.number));
  const mapped = await env.HISTORY_DB.prepare(
    'SELECT salesforce_id FROM issue_sync_creations WHERE issue_number = ?',
  ).bind(issue.number).first();
  const path = mapped?.salesforce_id
    ? `/sobjects/ErAudio_Issue__c/${encodeURIComponent(mapped.salesforce_id)}`
    : `/sobjects/ErAudio_Issue__c/GitHub_Key__c/${key}`;
  await salesforceRequest(env, path, {
    method: 'PATCH',
    body: JSON.stringify(issueRecord(issue)),
  });
}

async function deleteSalesforceIssue(env, issue) {
  if (issue.pull_request || issue.repository?.full_name !== repo) return;
  try {
    const rows = await salesforceRequest(env,
      `/query?q=${encodeURIComponent(`SELECT Id FROM ErAudio_Issue__c WHERE GitHub_Key__c = '${issueKey(issue.number)}' LIMIT 1`)}`);
    if (rows.records?.[0]?.Id) {
      await salesforceRequest(env, `/sobjects/ErAudio_Issue__c/${rows.records[0].Id}`, { method: 'DELETE' });
    }
  } catch (error) {
    throw new Error(`Could not remove deleted GitHub issue from Salesforce: ${error.message}`);
  }
}

async function recordGithubEvent(env, deliveryId, payload) {
  if (!env.HISTORY_DB) throw new Error('Issue sync database is not configured.');
  const now = Math.floor(Date.now() / 1000);
  await env.HISTORY_DB.prepare(`INSERT OR IGNORE INTO issue_sync_deliveries
    (delivery_id, payload, received_at, next_attempt_at) VALUES (?, ?, ?, ?)`)
    .bind(deliveryId, JSON.stringify(payload), now, now).run();
}

export async function handleGithubWebhook(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const signature = request.headers.get('X-Hub-Signature-256');
  if (!env.GITHUB_WEBHOOK_SECRET) return json({ error: 'GitHub webhook is not configured.' }, 503);
  const bytes = await readBounded(request, maxWebhookBytes);
  if (!bytes) return json({ error: 'Webhook payload is too large.' }, 413);
  if (!await verifyWebhook(bytes, signature, env.GITHUB_WEBHOOK_SECRET)) return json({ error: 'Invalid webhook signature.' }, 401);
  if (request.headers.get('X-GitHub-Event') !== 'issues') return new Response(null, { status: 204 });
  const deliveryId = request.headers.get('X-GitHub-Delivery');
  if (!/^[0-9a-f-]{36}$/i.test(deliveryId || '')) return json({ error: 'Invalid webhook delivery ID.' }, 400);
  let event;
  try {
    event = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: 'Invalid webhook JSON.' }, 400);
  }
  if (event.repository?.full_name !== repo || event.issue?.pull_request) return new Response(null, { status: 204 });
  if (!['opened', 'edited', 'closed', 'reopened', 'labeled', 'unlabeled', 'deleted'].includes(event.action)) {
    return new Response(null, { status: 204 });
  }
  try {
    await recordGithubEvent(env, deliveryId, { action: event.action, issue: event.issue });
    return json({ accepted: true }, 202);
  } catch (error) {
    console.error('GitHub issue webhook could not be queued:', error.message);
    return json({ error: 'Issue sync is temporarily unavailable.' }, 503);
  }
}

async function issueFromPayload(env, payload) {
  let issue = payload.issue;
  if (payload.action === 'deleted') {
    issue.repository = { full_name: repo };
    await deleteSalesforceIssue(env, issue);
    return;
  }
  issue = await githubRequest(env, `/repos/${repo}/issues/${issue.number}`);
  issue.repository = { full_name: repo };
  await saveGithubIssueToSalesforce(env, issue);
}

export async function processGithubDeliveries(env, limit = 10) {
  if (!env.HISTORY_DB) throw new Error('Issue sync database is not configured.');
  const now = Math.floor(Date.now() / 1000);
  const due = await env.HISTORY_DB.prepare(`SELECT delivery_id, payload, attempt_count
    FROM issue_sync_deliveries
    WHERE processed_at IS NULL AND next_attempt_at <= ?
    ORDER BY received_at, id LIMIT ?`).bind(now, limit).all();
  for (const delivery of due.results || []) {
    const nextAttempt = delivery.attempt_count + 1;
    try {
      await issueFromPayload(env, JSON.parse(delivery.payload));
      await env.HISTORY_DB.prepare(`UPDATE issue_sync_deliveries
        SET processed_at = ?, attempt_count = ?, last_error = NULL WHERE delivery_id = ?`)
        .bind(now, nextAttempt, delivery.delivery_id).run();
    } catch (error) {
      const delay = Math.min(3600, 30 * (2 ** Math.min(nextAttempt - 1, 7)));
      const message = String(error.message || 'Issue synchronization failed.').slice(0, 1000);
      await env.HISTORY_DB.prepare(`UPDATE issue_sync_deliveries
        SET attempt_count = ?, next_attempt_at = ?, last_error = ? WHERE delivery_id = ?`)
        .bind(nextAttempt, now + delay, message, delivery.delivery_id).run();
      console.error(`GitHub issue delivery ${delivery.delivery_id} failed:`, message);
    }
  }
}

function parseIssueNumber(key) {
  const match = /^angleton\/ErAudio#([1-9]\d*)$/.exec(key || '');
  return match ? Number(match[1]) : null;
}

function issueResponse(issue) {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body || '',
    state: issue.state,
    labels: issue.labels,
    html_url: issue.html_url,
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    closed_at: issue.closed_at,
  };
}

function parseInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || typeof body.salesforceId !== 'string' || !/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(body.salesforceId)
    || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 255
    || typeof body.body !== 'string' || body.body.length > maxSalesforceBodyLength
    || !['Open', 'Closed'].includes(body.status)
    || (body.githubKey !== null && body.githubKey !== undefined && typeof body.githubKey !== 'string')
    || (body.expectedUpdatedAt !== null && body.expectedUpdatedAt !== undefined && typeof body.expectedUpdatedAt !== 'string')) {
    throw new Error('Invalid Salesforce issue data.');
  }
  return {
    salesforceId: body.salesforceId,
    githubKey: body.githubKey || '',
    title: body.title.trim(),
    body: body.body,
    status: body.status === 'Closed' ? 'closed' : 'open',
    expectedUpdatedAt: body.expectedUpdatedAt || '',
  };
}

async function createGithubIssue(env, input) {
  const mapped = await env.HISTORY_DB.prepare('SELECT issue_number FROM issue_sync_creations WHERE salesforce_id = ?')
    .bind(input.salesforceId).first();
  if (mapped?.issue_number) return { number: mapped.issue_number, created: false };
  const created = await githubRequest(env, `/repos/${repo}/issues`, {
    method: 'POST',
    body: JSON.stringify({ title: input.title, body: input.body }),
  });
  await env.HISTORY_DB.prepare(`INSERT INTO issue_sync_creations (salesforce_id, issue_number, issue_url, created_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(salesforce_id) DO UPDATE SET
    issue_number = excluded.issue_number, issue_url = excluded.issue_url`)
    .bind(input.salesforceId, created.number, created.html_url, Math.floor(Date.now() / 1000)).run();
  return { number: created.number, created: true };
}

export async function handleSalesforceSync(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (!env.SF_TO_WORKER_TOKEN) return json({ error: 'Salesforce sync is not configured.' }, 503);
  const suppliedToken = request.headers.get('X-ErAudio-Sync-Token') || '';
  if (!await constantTimeEqual(suppliedToken, env.SF_TO_WORKER_TOKEN)) {
    return json({ error: 'Unauthorized.' }, 401);
  }
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Expected JSON.' }, 415);
  }
  const bytes = await readBounded(request, 256 * 1024);
  if (!bytes) return json({ error: 'Issue payload is too large.' }, 413);
  let input;
  try {
    input = parseInput(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (error) {
    return json({ error: error.message || 'Invalid issue data.' }, 400);
  }
  try {
    if (!env.HISTORY_DB) throw new Error('Issue sync database is not configured.');
    let number = parseIssueNumber(input.githubKey);
    if (input.githubKey && !number) return json({ error: 'The Salesforce record has an invalid GitHub issue key.' }, 400);
    let newlyCreated = false;
    if (!number) {
      const created = await createGithubIssue(env, input);
      number = created.number;
      newlyCreated = created.created;
    }
    const path = `/repos/${repo}/issues/${number}`;
    const current = await githubRequest(env, path);
    if (input.expectedUpdatedAt && Date.parse(current.updated_at) !== Date.parse(input.expectedUpdatedAt)) {
      return json({ error: 'This issue changed on GitHub since Salesforce last loaded it. Reload before trying again.' }, 409);
    }
    if (!input.githubKey && !newlyCreated
      && (current.title !== input.title || (current.body || '') !== input.body || current.state !== input.status)) {
      return json({ error: 'This Salesforce record already maps to a different GitHub version. Reload before trying again.' }, 409);
    }
    const updated = await githubRequest(env, path, {
      method: 'PATCH',
      body: JSON.stringify({ title: input.title, body: input.body, state: input.status }),
    });
    return json({ issue: issueResponse(updated) });
  } catch (error) {
    console.error('Salesforce issue sync failed:', error.message);
    return json({ error: 'GitHub issue sync failed. Check the issue status and try again.' }, 502);
  }
}
