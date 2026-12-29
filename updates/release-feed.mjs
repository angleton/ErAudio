import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function updateFeed(version, url, signature, publishedAt = new Date().toISOString()) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error('Invalid desktop release version.');
  }
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('The desktop installer URL must use HTTPS.');
  }
  if (typeof signature !== 'string' || !signature.trim()) throw new Error('The updater signature is missing.');
  if (!Number.isFinite(Date.parse(publishedAt))) throw new Error('The desktop publication date is invalid.');
  return {
    version,
    notes: `ErAudio Desktop ${version}`,
    pub_date: publishedAt,
    platforms: { 'windows-x86_64': { url: parsed.href, signature: signature.trim() } },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 6) throw new Error('Expected version, installer URL, signature file, and output file.');
  const [, , version, url, signaturePath, output] = process.argv;
  const signature = await readFile(signaturePath, 'utf8');
  await writeFile(output, JSON.stringify(updateFeed(version, url, signature), null, 2));
}
