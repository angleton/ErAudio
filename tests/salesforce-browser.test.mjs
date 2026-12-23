import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

const origin = 'http://localhost:8765';
const salesforce = 'https://orgfarm-74046e7f0b-dev-ed.develop.my.salesforce.com';
const publicSite = 'https://orgfarm-74046e7f0b-dev-ed.develop.my.salesforce-sites.com';
const api = '/services/data/v65.0';

async function setup(t, handler) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const asset = {
      '/salesforce/': ['../dist/salesforce/index.html', 'text/html'],
      '/assets/salesforce.js': ['../site/assets/salesforce.js', 'text/javascript'],
      '/assets/salesforce.css': ['../site/assets/salesforce.css', 'text/css'],
      '/assets/site.css': ['../site/assets/site.css', 'text/css'],
    }[path];
    if (!asset) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 200, contentType: asset[1], body: await readFile(new URL(asset[0], import.meta.url)) });
  });
  await page.route(`${salesforce}/**`, handler);
  await page.route(`${publicSite}/**`, handler);
  return page;
}

function json(route, data, status = 200) {
  return route.fulfill({
    status,
    headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization,content-type' },
    contentType: 'application/json',
    body: JSON.stringify(data),
  });
}

test('shows paginated public issues without sign-in or edit controls', async (t) => {
  const page = await setup(t, (route) => {
    const req = route.request();
    assert.equal(new URL(req.url()).origin, publicSite);
    assert.equal(req.method(), 'GET');
    assert.equal(req.headers().authorization, undefined);
    if (new URL(req.url()).searchParams.has('after')) {
      return json(route, { records: [{ Id: 'a01000000000002AAA', Name: 'ISS-2', title: 'Second', status: 'Closed' }], nextCursor: null });
    }
    return json(route, {
      records: [{ Id: 'a01000000000001AAA', Name: 'ISS-1', title: '<script>unsafe</script>', status: 'Open' }],
      nextCursor: 'a01000000000001AAA',
    });
  });
  await page.goto(`${origin}/salesforce/`);
  await page.getByText('2 issues loaded.').waitFor();
  assert.match(await page.locator('.sf-tracker').textContent(), /refreshed manually while automatic synchronization is disabled/);
  assert.equal(await page.getByText('<script>unsafe</script>', { exact: true }).count(), 1);
  assert.equal(await page.locator('#sf-issues script').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Edit' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Delete' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'New issue' }).isHidden(), true);
});

test('rejects unsolicited or mismatched OAuth responses before exchanging a code', async (t) => {
  let requests = 0;
  const page = await setup(t, (route) => {
    requests++;
    return route.abort();
  });
  await page.goto(`${origin}/salesforce/?code=untrusted&state=wrong`);
  assert.match(await page.locator('#sf-status').textContent(), /session is missing/i);
  assert.equal(requests, 0);
  assert.equal(new URL(page.url()).search, '');
  assert.equal(await page.locator('#sf-signed-in').isHidden(), true);

  await page.evaluate(() => sessionStorage.setItem('eraudio-salesforce-pkce', JSON.stringify({ verifier: 'v', state: 'expected' })));
  await page.goto(`${origin}/salesforce/?code=untrusted&state=wrong`);
  assert.match(await page.locator('#sf-status').textContent(), /could not be verified/i);
  assert.equal(requests, 0);
});

test('loads paginated issues safely and creates and edits Salesforce records without delete controls', async (t) => {
  let issues = [
    { Id: 'a01000000000001AAA', Name: 'ISS-00001', Title__c: '<img src=x onerror=alert(1)>', Body__c: '<script>bad()</script>', Status__c: 'Open', Labels__c: '["bug","<b>unsafe</b>"]', GitHub_Key__c: 'angleton/ErAudio#1', GitHub_URL__c: 'https://github.com/angleton/ErAudio/issues/1', Sync_Status__c: 'Synced' },
    { Id: 'a01000000000002AAA', Name: 'ISS-00002', Title__c: 'Second', Body__c: '', Status__c: 'Closed', Labels__c: 'unparseable label', GitHub_URL__c: 'https://example.com/not-github' },
  ];
  const methods = [];
  let revoked = false;
  const page = await setup(t, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (new URL(req.url()).origin === publicSite) {
      return json(route, { records: issues.map((issue) => ({
        Id: issue.Id, Name: issue.Name, title: issue.Title__c, body: issue.Body__c,
        status: issue.Status__c, labels: issue.Labels__c, githubKey: issue.GitHub_Key__c, githubUrl: issue.GitHub_URL__c,
      })), nextCursor: null });
    }
    if (path === '/services/oauth2/token') return json(route, { access_token: 'test-token', instance_url: salesforce });
    if (path === '/services/oauth2/revoke') {
      assert.equal(new URLSearchParams(req.postData()).get('token'), 'test-token');
      revoked = true;
      return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': origin } });
    }
    assert.equal(req.headers().authorization, 'Bearer test-token');
    if (path === `${api}/query`) {
      assert.match(new URL(req.url()).searchParams.get('q'), /\bFROM ErAudio_Issue__c\b/);
      assert.match(new URL(req.url()).searchParams.get('q'), /\bLabels__c\b/);
      assert.match(new URL(req.url()).searchParams.get('q'), /\bSync_Status__c\b/);
      assert.match(new URL(req.url()).searchParams.get('q'), /\bSync_Error__c\b/);
      return json(route, { records: issues.slice(0, 1), nextRecordsUrl: `${api}/query/next-1` });
    }
    if (path === `${api}/query/next-1`) return json(route, { records: issues.slice(1) });
    if (path.startsWith(`${api}/sobjects/ErAudio_Issue__c`)) {
      methods.push(req.method());
      const id = path.split('/').pop();
      if (req.method() === 'POST') {
        issues.push({ Id: 'a01000000000003AAA', Name: 'ISS-00003', ...req.postDataJSON() });
        return json(route, { id: 'a01000000000003AAA', success: true }, 201);
      }
      if (req.method() === 'PATCH') {
        issues = issues.map((issue) => issue.Id === id ? { ...issue, ...req.postDataJSON() } : issue);
      } else if (req.method() === 'DELETE') {
        issues = issues.filter((issue) => issue.Id !== id);
      }
      return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': origin } });
    }
    return route.abort();
  });
  await page.addInitScript(() => sessionStorage.setItem('eraudio-salesforce-pkce', JSON.stringify({ verifier: 'verifier', state: 'state' })));
  await page.goto(`${origin}/salesforce/?code=test&state=state`);
  await page.getByText('2 issues loaded.').waitFor();
  assert.equal(await page.locator('#sf-issues img, #sf-issues script').count(), 0);
  assert.equal(await page.getByText('<script>bad()</script>', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Labels: bug, <b>unsafe</b>', { exact: false }).count(), 1);
  assert.equal(await page.getByText('Labels: unparseable label', { exact: false }).count(), 1);
  assert.equal(await page.locator('#sf-issues b').count(), 0);
  assert.equal(await page.getByRole('link', { name: 'View original on GitHub' }).count(), 1);
  assert.equal(await page.getByText(/GitHub sync: synced/).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Delete' }).count(), 0);

  await page.getByRole('button', { name: 'New issue' }).click();
  await page.locator('#sf-title').fill('Test issue');
  await page.locator('#sf-body').fill('Test description');
  await page.getByRole('button', { name: 'Save issue' }).click();
  await page.getByText(/GitHub sync requires the integration to be configured/).waitFor();
  assert.equal(await page.locator('.sf-issue').count(), 3);
  const created = page.locator('.sf-issue').filter({ hasText: 'Test issue' });
  await created.getByRole('button', { name: 'Edit' }).click();
  await page.locator('#sf-title').fill('Updated issue');
  await page.locator('#sf-state').selectOption({ label: 'Closed' });
  await page.getByRole('button', { name: 'Save issue' }).click();
  await page.getByText('Updated issue', { exact: true }).waitFor();
  assert.equal(issues.find((issue) => issue.Id === 'a01000000000003AAA').Status__c, 'Closed');
  assert.equal(await page.getByRole('button', { name: 'Delete' }).count(), 0);
  assert.deepEqual(methods, ['POST', 'PATCH']);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('Signed out.', { exact: true }).waitFor();
  assert.equal(revoked, true);
  assert.equal(await page.locator('#sf-signed-in').isHidden(), true);
  assert.equal(await page.locator('.sf-issue').count(), 3);
  assert.equal(await page.getByRole('button', { name: 'Edit' }).count(), 0);
});

test('reports API errors and clears the view when a session expires', async (t) => {
  let expired = false;
  const page = await setup(t, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/services/oauth2/token') return json(route, { access_token: 'test-token', instance_url: salesforce });
    if (expired) return json(route, [{ message: 'Expired' }], 401);
    return json(route, [{ message: 'Access denied by Salesforce' }], 403);
  });
  await page.addInitScript(() => sessionStorage.setItem('eraudio-salesforce-pkce', JSON.stringify({ verifier: 'verifier', state: 'state' })));
  await page.goto(`${origin}/salesforce/?code=test&state=state`);
  await page.getByText('Access denied by Salesforce').waitFor();
  expired = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByText('Your Salesforce session expired. Please sign in again.').waitFor();
  assert.equal(await page.locator('#sf-signed-in').isHidden(), true);
});
