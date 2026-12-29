const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('workflow versions increase across runs and retry attempts', async () => {
  const { workflowVersion } = await import('../build-version.mjs');
  const env = (run, attempt) => ({
    GITHUB_ACTIONS: 'true', GITHUB_RUN_NUMBER: String(run), GITHUB_RUN_ATTEMPT: String(attempt),
  });

  assert.equal(workflowVersion({}), null);
  assert.equal(workflowVersion(env(1, 1)), '2.1.1');
  assert.equal(workflowVersion(env(1, 2)), '2.1.2');
  assert.equal(workflowVersion(env(2, 1)), '2.2.1');
  for (const invalid of [env(0, 1), env(1, 0), env(65536, 1), env(1, 65536), env('01', 1), env('x', 1)]) {
    assert.throws(() => workflowVersion(invalid), /cannot generate a desktop version/i);
  }
});

test('desktop release feed describes the signed Windows installer and rejects unsafe inputs', async () => {
  const { updateFeed } = await import('../release-feed.mjs');
  const url = 'https://github.com/angleton/ErAudio/releases/download/desktop-2.20.1/ErAudio%20Desktop-setup.exe';
  const feed = updateFeed('2.20.1', url, ' signature\n', '2026-12-29T14:00:00.000Z');
  assert.deepEqual(feed, {
    version: '2.20.1', notes: 'ErAudio Desktop 2.20.1', pub_date: '2026-12-29T14:00:00.000Z',
    platforms: { 'windows-x86_64': { url, signature: 'signature' } },
  });

  assert.throws(() => updateFeed('2.20.1', 'http://example.test/installer', 'signature'), /HTTPS/);
  assert.throws(() => updateFeed('2.20.1', url, ''), /signature/);
  assert.throws(() => updateFeed('2.020.1', url, 'signature'), /version/);
});

test('release feed command writes the installer signature into the published manifest', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'eraudio-feed-test-'));
  const signature = path.join(directory, 'installer.sig');
  const output = path.join(directory, 'latest.json');
  try {
    await fs.writeFile(signature, 'signed-installer\n');
    const url = 'https://github.com/angleton/ErAudio/releases/download/desktop-2.20.1/installer.exe';
    const result = spawnSync(process.execPath, [
      path.join(__dirname, '..', 'release-feed.mjs'), '2.20.1', url, signature, output,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const feed = JSON.parse(await fs.readFile(output, 'utf8'));
    assert.equal(feed.version, '2.20.1');
    assert.deepEqual(feed.platforms['windows-x86_64'], { url, signature: 'signed-installer' });
  } finally {
    await fs.unlink(signature);
    await fs.unlink(output).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await fs.rmdir(directory);
  }
});
