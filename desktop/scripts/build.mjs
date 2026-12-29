import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEnvironment, containsPrivateBuildPath, privateBuildPaths } from './build-privacy.mjs';
import { workflowVersion } from '../../updates/build-version.mjs';

const attestable = process.argv.length === 3 && process.argv[2] === '--no-updater-signature';
if ((!attestable && process.argv.length !== 2) || process.env.CARGO_BUILD_TARGET) {
  throw new Error('The privacy-checked build does not support custom build arguments or targets.');
}
if (process.env.CARGO_TARGET_DIR && !isAbsolute(process.env.CARGO_TARGET_DIR)) {
  throw new Error('CARGO_TARGET_DIR must be an absolute path for the privacy-checked build.');
}

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = resolve(desktop, '..');
const paths = privateBuildPaths(process.env, repository);
const env = buildEnvironment(process.env, paths);
const cli = join(desktop, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: desktop, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const target = process.env.CARGO_TARGET_DIR
  ? process.env.CARGO_TARGET_DIR
  : join(desktop, 'src-tauri', 'target');
const executable = join(target, 'release', process.platform === 'win32' ? 'eraudio-desktop.exe' : 'eraudio-desktop');
async function checkExecutable() {
  if (containsPrivateBuildPath(await readFile(executable), paths, process.env.USERNAME)) {
    throw new Error('The desktop executable contains a local build path. Do not distribute the installer.');
  }
}
const version = workflowVersion(process.env);
const overrides = {
  ...(attestable ? { bundle: { createUpdaterArtifacts: false } } : {}),
  ...(version ? { version } : {}),
};
const config = Object.keys(overrides).length ? ['--config', JSON.stringify(overrides)] : [];
if (version) console.log(`Generated desktop version: ${version}`);
run('build', '--no-bundle', ...config);
await checkExecutable();
run('bundle', ...config);
await checkExecutable();
console.log('Desktop executable passed the local build-path check.');
