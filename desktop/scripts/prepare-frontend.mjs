import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(desktop, '..');
const output = join(desktop, 'frontend');
await mkdir(output, { recursive: true });

for (const name of ['ErAudio.json', 'app.js', 'history.js', 'history-sync.js', 'local-audio.js', 'styles.css', 'privacy.html']) {
  await cp(join(root, name), join(output, name));
}
for (const name of ['bpm', 'visualizer', 'skin']) {
  await cp(join(root, name), join(output, name), { recursive: true });
}
await mkdir(join(output, 'assets', 'desktop'), { recursive: true });
await cp(join(root, 'assets', 'desktop', 'eraudio.ico'), join(output, 'assets', 'desktop', 'eraudio.ico'));
await mkdir(join(output, 'updates'), { recursive: true });
for (const name of ['web.js', 'playback.js', 'desktop.js', 'updates.css']) {
  await cp(join(root, 'updates', name), join(output, 'updates', name));
}
for (const name of ['desktop.css', 'desktop.js', 'desktop-audio-worklet.js']) {
  await cp(join(desktop, name), join(output, name));
}

const html = await readFile(join(root, 'index.html'), 'utf8');
const insertion = '<script src="app.js" defer></script>';
if (!html.includes(insertion)) throw new Error('Could not locate the player script in index.html.');
await writeFile(join(output, 'index.html'), html.replace(insertion,
  '<link rel="stylesheet" href="desktop.css">\n  <script src="updates/desktop.js" defer></script>\n  <script src="desktop.js" defer></script>\n  ' + insertion));
