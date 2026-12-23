import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('draft posts are excluded from the site and pinned posts lead the published index', async (t) => {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const temp = await mkdtemp(join(tmpdir(), 'eraudio-blog-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const site = join(temp, 'site');
  await cp(join(root, 'site'), site, { recursive: true });

  const postPath = join(site, 'posts', 'test-pinned-post.md');
  const post = (draft) => `---
title: Pinned Test Post
date: 2090-01-01
draft: ${draft}
pinned: true
---
Draft content for the publishing test.
`;
  await writeFile(postPath, post(true));
  await writeFile(join(site, 'posts', 'test-newer-post.md'), `---
title: Newer Test Post
date: 2091-01-01
---
Newer content.
`);

  function build(name) {
    const output = join(temp, name);
    execFileSync(process.execPath, [
      join(root, 'node_modules', '@11ty', 'eleventy', 'cmd.cjs'),
      `--config=${join(root, 'eleventy.config.cjs')}`,
      '--input=site',
      `--output=${name}`,
      '--quiet',
    ], { cwd: temp });
    return output;
  }

  const draftOutput = build('draft-output');
  const draftIndex = await readFile(join(draftOutput, 'blog', 'index.html'), 'utf8');
  assert.doesNotMatch(draftIndex, /Pinned Test Post|Draft content for the publishing test/);
  await assert.rejects(readFile(join(draftOutput, 'blog', 'test-pinned-post', 'index.html')), { code: 'ENOENT' });
  assert.match(draftIndex, /Newer Test Post/);

  await writeFile(postPath, post(false));
  const publishedOutput = build('published-output');
  const publishedIndex = await readFile(join(publishedOutput, 'blog', 'index.html'), 'utf8');
  const publishedPost = await readFile(join(publishedOutput, 'blog', 'test-pinned-post', 'index.html'), 'utf8');
  assert.match(publishedPost, /Draft content for the publishing test/);
  const pinnedHeading = publishedIndex.indexOf('<h2><a href="/blog/test-pinned-post/">Pinned Test Post</a></h2>');
  const newerHeading = publishedIndex.indexOf('<h2><a href="/blog/test-newer-post/">Newer Test Post</a></h2>');
  assert.ok(pinnedHeading !== -1 && newerHeading !== -1 && pinnedHeading < newerHeading);
});
