import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

test('custom 404 redirects only single YouTube-ID paths to ErAudio', async (t) => {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const output = await mkdtemp(join(tmpdir(), 'eraudio-404-test-'));
  t.after(() => rm(output, { recursive: true, force: true }));

  execFileSync(process.execPath, [
    join(root, 'node_modules', '@11ty', 'eleventy', 'cmd.cjs'),
    `--config=${join(root, 'eleventy.config.cjs')}`,
    `--input=${join(root, 'site')}`,
    `--output=${output}`,
    '--quiet',
  ], { cwd: root });

  const html = await readFile(join(output, '404.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'custom 404 page should include its path redirect');
  assert.match(html, /Page not found/);

  function destination(pathname, search = '', hash = '') {
    let redirect;
    runInNewContext(script, {
      URLSearchParams,
      location: { pathname, search, hash, replace: (value) => { redirect = value; } },
    });
    return redirect;
  }

  assert.equal(destination('/kG7lvQ1rPAA'), '/eraudio/?video=kG7lvQ1rPAA');
  assert.equal(destination('/kG7lvQ1rPAA', '?utm_source=share', '#t=12'),
    '/eraudio/?utm_source=share&video=kG7lvQ1rPAA#t=12');
  assert.equal(destination('/not-found'), undefined);
  assert.equal(destination('/short/kG7lvQ1rPAA'), undefined);
});
