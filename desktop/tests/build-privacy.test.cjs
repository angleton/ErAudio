const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

test('build preserves existing flags and passes paths with spaces as one argument', async () => {
  const { buildEnvironment, privateBuildPaths } = await import('../scripts/build-privacy.mjs');
  const env = buildEnvironment({ RUSTFLAGS: '-C debuginfo=0' }, ['C:\\Users\\A Person']);
  assert.deepEqual(env.CARGO_ENCODED_RUSTFLAGS.split('\x1f'), [
    '-C', 'debuginfo=0', '--remap-path-prefix=C:\\Users\\A Person=/build',
  ]);
  const encoded = buildEnvironment({ CARGO_ENCODED_RUSTFLAGS: '-C\x1fopt-level=2', RUSTFLAGS: 'ignored' }, ['C:\\Users\\A Person']);
  assert.deepEqual(encoded.CARGO_ENCODED_RUSTFLAGS.split('\x1f'), [
    '-C', 'opt-level=2', '--remap-path-prefix=C:\\Users\\A Person=/build',
  ]);
  const parent = path.resolve(process.cwd(), 'build-root');
  const repository = path.join(parent, 'nested-repository');
  const paths = privateBuildPaths({ ...process.env, CARGO_HOME: parent }, repository);
  assert.ok(paths.indexOf(parent) < paths.indexOf(repository));
});

test('privacy check detects local paths in UTF-8 and UTF-16 binaries', async () => {
  const { containsPrivateBuildPath } = await import('../scripts/build-privacy.mjs');
  const paths = ['C:\\Users\\A Person'];
  assert.equal(containsPrivateBuildPath(Buffer.from('c:/users/a person/.cargo/source.rs'), paths), true);
  assert.equal(containsPrivateBuildPath(Buffer.from('C:\\Users\\A Person\\source.rs', 'utf16le'), paths), true);
  assert.equal(containsPrivateBuildPath(Buffer.concat([Buffer.from([0]), Buffer.from('C:\\Users\\A Person\\source.rs', 'utf16le')]), paths), true);
  assert.equal(containsPrivateBuildPath(Buffer.from('/build/.cargo/source.rs'), paths), false);
  assert.equal(containsPrivateBuildPath(Buffer.from('/build\\A Person\\.cargo\\source.rs'), paths, 'A Person'), true);
});
