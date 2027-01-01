import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import worker from '../cloudflare/share/_worker.js';

const share = 'https://eraudio.ericangleton.com/dwDQAdNgyCA';
const metadata = {
  title: 'Mistral & "friends" <live>',
  author_name: 'Artist & guests',
  thumbnail_url: 'https://i.ytimg.com/vi/dwDQAdNgyCA/hqdefault.jpg',
};

test('share page provides video metadata and opens ErAudio at the requested position', async (t) => {
  let upstream;
  t.mock.method(globalThis, 'fetch', async (url) => {
    upstream = new URL(url);
    return Response.json(metadata);
  });
  const result = await worker.fetch(new Request(`${share}?t=60s&utm_source=share`));
  const html = await result.text();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(upstream.origin + upstream.pathname, 'https://www.youtube.com/oembed');
  assert.equal(upstream.searchParams.get('url'), 'https://www.youtube.com/watch?v=dwDQAdNgyCA');
  assert.match(html, /<meta property="og:title" content="Mistral &amp; &quot;friends&quot; &lt;live&gt;">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/i\.ytimg\.com\/vi\/dwDQAdNgyCA\/hqdefault\.jpg">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/eraudio\.ericangleton\.com\/dwDQAdNgyCA\?t=60s">/);
  assert.match(html, /href="https:\/\/ericangleton\.com\/eraudio\/\?video=dwDQAdNgyCA&amp;t=60s"/);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script);
  let destination;
  runInNewContext(script, {
    document: { getElementById: () => ({ href: 'https://ericangleton.com/eraudio/?video=dwDQAdNgyCA&t=60s' }) },
    location: { replace: (value) => { destination = value; } },
  });
  assert.equal(destination, 'https://ericangleton.com/eraudio/?video=dwDQAdNgyCA&t=60s');
});

test('share pages support no timestamp, zero seconds, and HEAD requests', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(metadata));
  const plain = await worker.fetch(new Request(share));
  assert.match(await plain.text(), /href="https:\/\/ericangleton\.com\/eraudio\/\?video=dwDQAdNgyCA"/);
  const zero = await worker.fetch(new Request(`${share}?t=0s`));
  assert.match(await zero.text(), /video=dwDQAdNgyCA&amp;t=0s/);
  const head = await worker.fetch(new Request(share, { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('share pages preserve fractional cue-point positions in previews and player links', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(metadata));
  for (const time of ['18.123456789s', '1e-7s']) {
    const result = await worker.fetch(new Request(`${share}?t=${time}`));
    const html = await result.text();
    assert.equal(result.status, 200);
    assert.ok(html.includes(`content="${share}?t=${time}"`));
    assert.ok(html.includes(`href="https://ericangleton.com/eraudio/?video=dwDQAdNgyCA&amp;t=${time}"`));
  }
});

test('share pages accept MM:SS timestamps and forward their position in seconds', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(metadata));
  for (const [time, seconds] of [['0:00', '0'], ['50:19', '3019'], ['125:01.5', '7501.5']]) {
    const result = await worker.fetch(new Request(`${share}?t=${time}`));
    const html = await result.text();
    assert.equal(result.status, 200);
    assert.ok(html.includes(`content="${share}?t=${seconds}s"`));
    assert.ok(html.includes(`href="https://ericangleton.com/eraudio/?video=dwDQAdNgyCA&amp;t=${seconds}s"`));
  }
});

test('share pages preserve explicit autoplay settings for the player and canonical link', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(metadata));
  for (const autoplay of ['0', '1']) {
    const result = await worker.fetch(new Request(`${share}?t=50:19&autoplay=${autoplay}`));
    const html = await result.text();
    assert.equal(result.status, 200);
    assert.ok(html.includes(`content="${share}?t=3019s&amp;autoplay=${autoplay}"`));
    assert.ok(html.includes(`href="https://ericangleton.com/eraudio/?video=dwDQAdNgyCA&amp;t=3019s&amp;autoplay=${autoplay}"`));
  }
  const plain = await worker.fetch(new Request(`${share}?autoplay=0`));
  assert.ok((await plain.text()).includes('href="https://ericangleton.com/eraudio/?video=dwDQAdNgyCA&amp;autoplay=0"'));
});

test('invalid links and methods do not request YouTube metadata', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected request'); });
  for (const path of ['/bad', '/dwDQAdNgyCA/extra']) {
    assert.equal((await worker.fetch(new Request(`https://eraudio.ericangleton.com${path}`))).status, 404);
  }
  for (const time of ['-1s', '1.s', '.5s', '1e309s', '1e-999s', '1', '9007199254740992s', '1s&t=2s',
    '-1:00', '1:60', '1:5', '1:00:', '150119987579017:00', '1:00&t=2s']) {
    assert.equal((await worker.fetch(new Request(`${share}?t=${time}`))).status, 400);
  }
  for (const setting of ['', 'true', '2', '1&autoplay=0']) {
    assert.equal((await worker.fetch(new Request(`${share}?autoplay=${setting}`))).status, 400);
  }
  const post = await worker.fetch(new Request(share, { method: 'POST' }));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  assert.equal(upstream.mock.callCount(), 0);
});

test('metadata failures are explicit and leave a usable player link', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 503 }));
  const log = t.mock.method(console, 'error', () => {});
  const failure = await worker.fetch(new Request(`${share}?t=30.123456789s`));
  assert.equal(failure.status, 502);
  assert.match(await failure.text(), /Could not load the video preview.*video=dwDQAdNgyCA&amp;t=30\.123456789s/);
  assert.equal(log.mock.callCount(), 1);
  const clockFailure = await worker.fetch(new Request(`${share}?t=50:19.125&autoplay=0`));
  assert.equal(clockFailure.status, 502);
  assert.match(await clockFailure.text(), /Could not load the video preview.*video=dwDQAdNgyCA&amp;t=3019\.125s&amp;autoplay=0/);
  upstream.mock.mockImplementation(async () => Response.json({ ...metadata, thumbnail_url: 'https://example.com/image' }));
  assert.equal((await worker.fetch(new Request(share))).status, 502);
});
