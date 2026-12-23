import { homedir, tmpdir } from 'node:os';
import { dirname, parse, resolve } from 'node:path';

export function privateBuildPaths(env, repository) {
  const paths = [repository, homedir(), env.CARGO_HOME, env.RUSTUP_HOME, tmpdir()]
    .filter(Boolean)
    .map((path) => resolve(path));
  if (process.platform === 'win32' && env.USERPROFILE) {
    paths.push(dirname(resolve(env.USERPROFILE)));
  }
  return [...new Set(paths.filter((path) => path !== parse(path).root))]
    .sort((a, b) => a.length - b.length);
}

export function buildEnvironment(env, paths) {
  const flags = env.CARGO_ENCODED_RUSTFLAGS !== undefined
    ? env.CARGO_ENCODED_RUSTFLAGS.split('\x1f').filter(Boolean)
    : (env.RUSTFLAGS || '').split(/\s+/).filter(Boolean);
  for (const path of paths) flags.push(`--remap-path-prefix=${path}=/build`);
  return { ...env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') };
}

export function containsPrivateBuildPath(bytes, paths, username) {
  const normalize = (text) => text.toLowerCase().replaceAll('\\', '/');
  const texts = [bytes.toString('utf8'), bytes.toString('utf16le'), bytes.subarray(1).toString('utf16le')]
    .map(normalize);
  const markers = username ? [...paths, `/build/${username}/`] : paths;
  return markers.some((path) => texts.some((text) => text.includes(normalize(path))));
}
