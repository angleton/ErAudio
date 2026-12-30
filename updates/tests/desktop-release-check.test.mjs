import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { desktopReleaseNeeded } from '../desktop-release-check.mjs';

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'eraudio-release-check-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (path, contents) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const commit = () => {
    git('add', '--all');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Test changes');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  write('app.js', 'original');
  write('README.md', 'original');
  write('updates/playback.js', 'original');
  const baseline = commit();
  git('tag', 'desktop-2.24.1');
  const feed = { version: '2.24.1', platforms: { 'windows-x86_64': {
    url: 'https://github.com/angleton/ErAudio/releases/download/desktop-2.24.1/installer.exe',
  } } };
  return { cwd, git, write, commit, baseline, feed };
}

test('scheduled desktop release ignores documentation and tests but includes shipped changes', (t) => {
  const { cwd, write, commit, baseline, feed } = repository(t);
  const needed = (revision) => desktopReleaseNeeded(feed, revision, 'angleton/ErAudio', cwd);
  assert.equal(needed(baseline), false);
  write('README.md', 'documentation only');
  write('updates/README.md', 'documentation only');
  write('updates/tests/new.test.mjs', 'test only');
  write('desktop/tests/example.test.cjs', 'test only');
  write('visualizer/README.md', 'documentation only');
  write('visualizer/preview.js', 'preview only');
  assert.equal(needed(commit()), false);
  write('updates/playback.js', 'desktop playback change');
  assert.equal(needed(commit()), true);
  write('updates/playback.js', 'original');
  assert.equal(needed(commit()), false);
  write('desktop/src-tauri/src/new-module.rs', 'native change');
  assert.equal(needed(commit()), true);
  rmSync(join(cwd, 'desktop/src-tauri/src/new-module.rs'));
  write('app.js', 'shared player change');
  assert.equal(needed(commit()), true);
  write('app.js', 'original');
  write('visualizer/new-effect.js', 'new visualizer code');
  assert.equal(needed(commit()), true);
});

test('release checks use the feed version and fail closed on invalid baselines', (t) => {
  const { cwd, git, write, commit, baseline, feed } = repository(t);
  write('app.js', 'new release');
  const newer = commit();
  git('tag', 'desktop-2.25.1');
  const latest = { version: '2.25.1', platforms: { 'windows-x86_64': {
    url: 'https://github.com/angleton/ErAudio/releases/download/desktop-2.25.1/installer.exe',
  } } };
  assert.equal(desktopReleaseNeeded(feed, newer, 'angleton/ErAudio', cwd), true);
  assert.equal(desktopReleaseNeeded(latest, newer, 'angleton/ErAudio', cwd), false);
  assert.throws(() => desktopReleaseNeeded(latest, baseline, 'angleton/ErAudio', cwd), /not an ancestor/);
  assert.throws(() => desktopReleaseNeeded({ ...feed, version: 'invalid' }, newer, 'angleton/ErAudio', cwd), /invalid version/);
  assert.throws(() => desktopReleaseNeeded({ ...feed, version: '2.26.1', platforms: { 'windows-x86_64': {
    url: 'https://github.com/angleton/ErAudio/releases/download/desktop-2.26.1/installer.exe',
  } } }, newer, 'angleton/ErAudio', cwd), /missing or is not an ancestor/);
  assert.throws(() => desktopReleaseNeeded({ ...feed, platforms: { 'windows-x86_64': {
    url: 'https://example.invalid/installer.exe',
  } } }, newer, 'angleton/ErAudio', cwd), /does not reference/);
});

test('release check command reports the decision for the workflow', (t) => {
  const { cwd, write, commit, baseline, feed } = repository(t);
  const feedPath = join(cwd, 'feed.json');
  writeFileSync(feedPath, JSON.stringify(feed));
  const script = fileURLToPath(new URL('../desktop-release-check.mjs', import.meta.url));
  const run = (revision) => execFileSync(process.execPath,
    [script, feedPath, revision, 'angleton/ErAudio'], { cwd, encoding: 'utf8' }).trim();
  assert.equal(run(baseline), 'false');
  write('updates/desktop.js', 'new desktop behavior');
  assert.equal(run(commit()), 'true');
});
