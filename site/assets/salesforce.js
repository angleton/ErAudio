const org = 'https://orgfarm-74046e7f0b-dev-ed.develop.my.salesforce.com';
const publicIssuesUrl = 'https://orgfarm-74046e7f0b-dev-ed.develop.my.salesforce-sites.com/eraudioissues/services/apexrest/eraudio/issues';
const clientId = '3MVG91oqviqJKoEGjNhBobcbNVzACl72X8MvtdXDPO43MIZGRJZiMUPR1mVm_GwUJEzbLf7xBbHnETiS9Jpf0';
const api = '/services/data/v65.0';
const authKey = 'eraudio-salesforce-pkce';
const allowedOrigins = ['https://ericangleton.com', 'http://localhost:8765'];
const $ = (id) => document.getElementById(id);
let accessToken = null;
let editingId = null;
let busy = false;

function status(message) {
  $('sf-status').textContent = message;
}

function showSignedIn(signedIn) {
  $('sf-signed-in').hidden = !signedIn;
  $('sf-signed-out').hidden = signedIn;
  if (!signedIn) {
    $('sf-issues').replaceChildren();
    $('sf-editor').hidden = true;
  }
}

function setBusy(value) {
  busy = value;
  for (const button of document.querySelectorAll('.sf-tracker button')) button.disabled = value;
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function redirectUri() {
  if (!allowedOrigins.includes(location.origin)) throw new Error('Sign-in is not configured for this website origin.');
  return `${location.origin}/salesforce/`;
}

async function signIn() {
  const redirect = redirectUri();
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  const state = encode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(authKey, JSON.stringify({ verifier, state }));
  const params = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect,
    scope: 'api', prompt: 'login', state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  location.assign(`${org}/services/oauth2/authorize?${params}`);
}

async function finishSignIn() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return false;
  history.replaceState(null, '', location.pathname);
  const stored = sessionStorage.getItem(authKey);
  sessionStorage.removeItem(authKey);
  if (!stored) throw new Error('The sign-in session is missing. Please try again.');
  const { verifier, state } = JSON.parse(stored);
  if (!state || params.get('state') !== state || !verifier) throw new Error('The sign-in response could not be verified. Please try again.');
  if (params.has('error')) throw new Error(`Salesforce sign-in failed: ${params.get('error_description') || params.get('error')}`);
  const response = await fetch(`${org}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri(),
      code: params.get('code'), code_verifier: verifier,
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error_description || result.error || 'Salesforce token exchange failed.');
  if (result.instance_url !== org || typeof result.access_token !== 'string' || !result.access_token) {
    throw new Error('Salesforce returned an unexpected account or token.');
  }
  accessToken = result.access_token;
  return true;
}

async function request(path, options = {}) {
  if (!accessToken) throw new Error('Sign in to Salesforce first.');
  const response = await fetch(`${org}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${accessToken}`, ...options.headers },
  });
  if (response.status === 401) {
    accessToken = null;
    showSignedIn(false);
    throw new Error('Your Salesforce session expired. Please sign in again.');
  }
  if (!response.ok) {
    let message = `Salesforce request failed (${response.status}).`;
    const data = await response.json().catch(() => null);
    if (Array.isArray(data) && data[0]?.message) message = data[0].message;
    throw new Error(message);
  }
  return response.status === 204 ? null : response.json();
}

function edit(issue = null) {
  editingId = issue?.Id || null;
  $('sf-editor-heading').textContent = issue ? 'Edit issue' : 'New issue';
  $('sf-title').value = issue?.Title__c || '';
  $('sf-state').value = issue?.Status__c || 'Open';
  $('sf-body').value = issue?.Body__c || '';
  $('sf-editor').hidden = false;
  $('sf-title').focus();
}

function button(text, handler) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.addEventListener('click', handler);
  return element;
}

function renderIssue(issue) {
  const article = document.createElement('article');
  article.className = 'sf-issue';
  const heading = document.createElement('h3');
  heading.textContent = issue.Title__c;
  const meta = document.createElement('p');
  meta.textContent = `${issue.Status__c} · ${issue.Name}`;
  if (issue.Sync_Status__c) meta.textContent += ` · GitHub sync: ${issue.Sync_Status__c.toLowerCase()}`;
  if (issue.GitHub_Key__c) meta.textContent += ` · ${issue.GitHub_Key__c}`;
  if (issue.Labels__c) {
    try {
      const labels = JSON.parse(issue.Labels__c);
      if (Array.isArray(labels) && labels.every((label) => typeof label === 'string') && labels.length) {
        meta.textContent += ` · Labels: ${labels.join(', ')}`;
      } else if (!Array.isArray(labels) || labels.some((label) => typeof label !== 'string')) {
        meta.textContent += ` · Labels: ${issue.Labels__c}`;
      }
    } catch {
      meta.textContent += ` · Labels: ${issue.Labels__c}`;
    }
  }
  const description = document.createElement('p');
  description.className = 'sf-issue-body';
  description.textContent = issue.Body__c || '';
  const actions = document.createElement('div');
  actions.className = 'sf-actions';
  if (accessToken) actions.append(button('Edit', () => edit(issue)));
  if (accessToken && issue.Sync_Error__c) {
    const syncError = document.createElement('p');
    syncError.className = 'sf-sync-error';
    syncError.textContent = issue.Sync_Error__c;
    actions.append(syncError);
  }
  if (/^https:\/\/github\.com\/angleton\/ErAudio\/issues\/[1-9]\d*$/.test(issue.GitHub_URL__c || '')) {
    const link = document.createElement('a');
    link.href = issue.GitHub_URL__c;
    link.textContent = 'View original on GitHub';
    link.rel = 'noopener noreferrer';
    actions.append(link);
  }
  article.append(heading, meta, description, actions);
  return article;
}

async function loadIssues() {
  const query = 'SELECT Id, Name, Title__c, Body__c, Status__c, Labels__c, GitHub_Key__c, GitHub_URL__c, Sync_Status__c, Sync_Error__c FROM ErAudio_Issue__c ORDER BY CreatedDate DESC';
  let path = `${api}/query?${new URLSearchParams({ q: query })}`;
  const issues = [];
  if (accessToken) {
    while (path) {
      const result = await request(path);
      issues.push(...result.records);
      path = result.nextRecordsUrl || null;
      if (path && !/^\/services\/data\/v65\.0\/query\/[A-Za-z0-9-]+$/.test(path)) {
        throw new Error('Salesforce returned an invalid continuation URL.');
      }
    }
  } else {
    let cursor = null;
    const seen = new Set();
    do {
      const url = new URL(publicIssuesUrl);
      if (cursor) url.searchParams.set('after', cursor);
      const response = await fetch(url, { credentials: 'omit' });
      if (!response.ok) throw new Error(`Public issues could not be loaded (${response.status}).`);
      const result = await response.json();
      if (!Array.isArray(result.records)) throw new Error('Salesforce returned an invalid issue list.');
      issues.push(...result.records.map((issue) => ({
        Id: issue.Id, Name: issue.Name, Title__c: issue.title, Body__c: issue.body,
        Status__c: issue.status, Labels__c: issue.labels, GitHub_Key__c: issue.githubKey, GitHub_URL__c: issue.githubUrl,
      })));
      cursor = result.nextCursor || null;
      if (cursor && (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(cursor) || seen.has(cursor))) {
        throw new Error('Salesforce returned an invalid issue cursor.');
      }
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  $('sf-issues').replaceChildren(...issues.map(renderIssue));
  status(issues.length ? `${issues.length} issue${issues.length === 1 ? '' : 's'} loaded.` : 'No issues yet.');
}

async function run(action) {
  if (busy) return;
  setBusy(true);
  try {
    await action();
  } catch (error) {
    status(error.message || 'An unexpected error occurred.');
  } finally {
    setBusy(false);
  }
}

$('sf-sign-in').addEventListener('click', () => run(signIn));
$('sf-new').addEventListener('click', () => edit());
$('sf-cancel').addEventListener('click', () => { $('sf-editor').hidden = true; });
$('sf-refresh').addEventListener('click', () => run(loadIssues));
$('sf-sign-out').addEventListener('click', () => run(async () => {
  const token = accessToken;
  accessToken = null;
  showSignedIn(false);
  const response = await fetch(`${org}/services/oauth2/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  });
  if (!response.ok) throw new Error('Signed out locally, but Salesforce could not revoke the session.');
  await loadIssues();
  status('Signed out.');
}));
$('sf-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    const title = $('sf-title').value.trim();
    if (!title) throw new Error('Enter a title.');
    const data = { Title__c: title, Status__c: $('sf-state').value, Body__c: $('sf-body').value };
    const suffix = editingId ? `/${encodeURIComponent(editingId)}` : '';
    await request(`${api}/sobjects/ErAudio_Issue__c${suffix}`, {
      method: editingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    $('sf-editor').hidden = true;
    await loadIssues();
    status('Saved in Salesforce. GitHub sync requires the integration to be configured; refresh to check its status.');
  });
});

run(async () => {
  if (await finishSignIn()) showSignedIn(true);
  await loadIssues();
});
