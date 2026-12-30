import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const desktopPaths = [
  'ErAudio.json', ':(top,glob)*.js', ':(top,glob)*.html', ':(top,glob)*.css',
  'bpm', 'visualizer', 'skin',
  'assets/desktop/eraudio.ico',
  'desktop/desktop.js', 'desktop/desktop.css', 'desktop/desktop-audio-worklet.js',
  'desktop/package.json', 'desktop/package-lock.json', 'desktop/scripts',
  'desktop/core/Cargo.toml', 'desktop/core/src',
  'desktop/src-tauri/Cargo.toml', 'desktop/src-tauri/Cargo.lock',
  'desktop/src-tauri/build.rs', 'desktop/src-tauri/tauri.conf.json',
  'desktop/src-tauri/src', 'desktop/src-tauri/windows',
  'updates',
  ':(exclude)bpm/README.md', ':(exclude)visualizer/README.md',
  ':(exclude)visualizer/preview.html', ':(exclude)visualizer/preview.js',
  ':(exclude)visualizer/carousel-preview.html', ':(exclude)visualizer/carousel-preview.js',
  ':(exclude)skin/README.md', ':(exclude)skin/eraudio-classic-preview.png',
  ':(exclude)updates/README.md', ':(exclude)updates/tests',
  ':(exclude)updates/desktop-release-check.mjs',
];

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

export function desktopReleaseNeeded(feed, revision, repository, cwd) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(feed?.version ?? '')) {
    throw new Error('The published desktop update feed has an invalid version.');
  }
  if (!/^[\da-f]{40}$/i.test(revision)) throw new Error('The target commit is invalid.');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('The repository name is invalid.');
  const installer = feed.platforms?.['windows-x86_64']?.url;
  const prefix = `https://github.com/${repository}/releases/download/desktop-${feed.version}/`;
  if (typeof installer !== 'string' || !installer.startsWith(prefix) || installer.length === prefix.length) {
    throw new Error('The published desktop update feed does not reference its versioned release.');
  }

  const baseline = `refs/tags/desktop-${feed.version}`;
  const ancestor = git(['merge-base', '--is-ancestor', baseline, revision], cwd);
  if (ancestor.status !== 0) {
    throw new Error(`The published desktop release is missing or is not an ancestor of the target commit: ${ancestor.stderr.trim()}`);
  }
  const diff = git(['diff', '--quiet', baseline, revision, '--', ...desktopPaths], cwd);
  if (diff.status === 0) return false;
  if (diff.status === 1) return true;
  throw new Error(`Could not compare desktop changes: ${diff.stderr.trim()}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 5) throw new Error('Expected the update feed, target commit, and repository.');
  const feed = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(desktopReleaseNeeded(feed, process.argv[3], process.argv[4], process.cwd()));
}
