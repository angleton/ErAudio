import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'dist');
const appOutput = join(output, 'eraudio');
const appFiles = [
  'ErAudio.json',
  'app.js',
  'history-sync.js',
  'history.js',
  'local-audio.js',
  'index.html',
  'styles.css',
];

await mkdir(appOutput, { recursive: true });
for (const file of appFiles) {
  await cp(join(root, file), join(appOutput, file));
}
await cp(join(root, 'visualizer'), join(appOutput, 'visualizer'), { recursive: true });
await cp(join(root, 'bpm'), join(appOutput, 'bpm'), { recursive: true });
await cp(join(root, 'skin'), join(appOutput, 'skin'), { recursive: true });
await mkdir(join(appOutput, 'assets', 'desktop'), { recursive: true });
await cp(join(root, 'assets', 'desktop', 'eraudio.ico'), join(appOutput, 'assets', 'desktop', 'eraudio.ico'));
await mkdir(join(appOutput, 'updates'), { recursive: true });
for (const file of ['web.js', 'playback.js', 'updates.css']) {
  await cp(join(root, 'updates', file), join(appOutput, 'updates', file));
}
await cp(join(root, 'privacy.html'), join(output, 'privacy.html'));
await cp(join(root, 'privacy.html'), join(appOutput, 'privacy.html'));
await writeFile(join(output, '.nojekyll'), '');

const buildId = process.env.GITHUB_SHA;
if (/^[\da-f]{40}$/i.test(buildId ?? '')) {
  const indexPath = join(appOutput, 'index.html');
  const index = await readFile(indexPath, 'utf8');
  const buildMeta = '<meta name="eraudio-build" content="">';
  if (!index.includes(buildMeta)) throw new Error('The ErAudio build metadata placeholder is missing.');
  await writeFile(indexPath, index.replace(buildMeta, `<meta name="eraudio-build" content="${buildId}">`));
  await writeFile(join(appOutput, 'version.json'), `${JSON.stringify({ buildId })}\n`);
}
