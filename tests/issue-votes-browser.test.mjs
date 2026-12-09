import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import worker from '../cloudflare/history-worker.mjs';
import { audience, testDatabase } from './history-fixture.mjs';

const endpoint = 'https://eraudio-history.angleton.workers.dev';
const html = `<!doctype html><html><body><ul>
  <li><a href="https://github.com/angleton/ErAudio/issues/5">Skins</a></li>
  <li><a href="https://github.com/angleton/ErAudio/issues/30">BPM in Rust</a></li>
  <li><a href="https://github.com/angleton/ErAudio/issues/999">Not votable</a></li>
  <li><a href="https://github.com/angleton/ErAudio/issues">All issues</a></li>
</ul><script src="/issue-votes.js" defer></script></body></html>`;

async function serve(t) {
  const server = createServer((req, res) => {
    (async () => {
      if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
      if (req.url === '/issue-votes.js') {
        return res.writeHead(200, { 'Content-Type': 'text/javascript' })
          .end(await readFile(new URL('../site/assets/issue-votes.js', import.meta.url)));
      }
      res.writeHead(404).end();
    })().catch((error) => {
      t.diagnostic(error.stack);
      res.writeHead(500).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('vote buttons show live counts, toggle, and survive a reload', { timeout: 20000 }, async (t) => {
  const origin = await serve(t);
  const db = testDatabase();
  t.after(() => db.close());
  const env = { APP_ORIGINS: origin, GOOGLE_CLIENT_ID: audience, HISTORY_DB: db, VOTE_ISSUES: '5,30' };

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  // Google Identity Services is unreachable in tests; anonymous voting must keep working.
  await page.route('https://accounts.google.com/**', (route) => route.abort());
  await page.route(`${endpoint}/**`, async (route) => {
    const request = route.request();
    const response = await worker.fetch(new Request(request.url(), {
      method: request.method(), headers: request.headers(), body: request.postData() ?? undefined,
    }), env);
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  });
  await page.goto(origin);

  const buttons = page.locator('.issue-vote:not(.vote-boost-accounts .issue-vote)');
  await buttons.first().waitFor();
  // Only the two allowlisted issue links gain buttons.
  assert.equal(await buttons.count(), 2);
  const skins = buttons.first();
  assert.equal(await skins.textContent(), '\u25B2 0');

  // The boost panel explains weighting; GitHub stays hidden without a configured client ID.
  const panel = page.locator('.vote-boost');
  assert.match(await panel.locator('p').textContent(), /count \u00D71\./);
  assert.equal(await panel.locator('button:visible').count(), 1);

  await skins.click();
  await page.locator('.issue-vote.voted').waitFor();
  assert.equal(await skins.textContent(), '\u25B2 1');
  assert.equal(await buttons.nth(1).textContent(), '\u25B2 0');

  await page.reload();
  const reloaded = page.locator('.issue-vote.voted');
  await reloaded.waitFor();
  assert.equal(await reloaded.textContent(), '\u25B2 1');

  await reloaded.click();
  await page.waitForFunction(() => document.querySelector('.issue-vote')?.textContent === '\u25B2 0');
  assert.equal(await page.locator('.issue-vote.voted').count(), 0);
});
