const shareOrigin = 'https://eraudio.ericangleton.com';
const playerOrigin = 'https://ericangleton.com/eraudio/';
const videoPath = /^\/([A-Za-z0-9_-]{11})\/?$/;

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function response(body, status = 200, method = 'GET') {
  return new Response(method === 'HEAD' ? null : body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const url = new URL(request.url);
    if (url.pathname === '/') return Response.redirect(playerOrigin, 302);
    const match = videoPath.exec(url.pathname);
    if (!match) return response('Invalid ErAudio share link.', 404, request.method);

    const videoId = match[1];
    const times = url.searchParams.getAll('t');
    const clock = times.length === 1 && /^\d+:[0-5]\d(?:\.\d+)?$/.test(times[0]);
    const seconds = clock ? times[0].split(':').map(Number).reduce((total, part) => (total * 60) + part, 0)
      : times.length === 1 && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?s$/i.test(times[0])
        ? Number(times[0].slice(0, -1)) : null;
    if (times.length && (times.length !== 1 || seconds === null
      || !Number.isFinite(seconds) || !Number.isSafeInteger(Math.floor(seconds))
      || (seconds === 0 && /[1-9]/.test(times[0].split(/[eE]/)[0])))) {
      return response('The shared link timestamp must be MM:SS or a nonnegative number of seconds followed by s.', 400, request.method);
    }
    const autoplay = url.searchParams.getAll('autoplay');
    if (autoplay.length > 1 || (autoplay.length === 1 && !['0', '1'].includes(autoplay[0]))) {
      return response('The shared link autoplay setting must be 0 or 1.', 400, request.method);
    }

    const playerUrl = new URL(playerOrigin);
    playerUrl.searchParams.set('video', videoId);
    const shareUrl = new URL(`/${videoId}`, shareOrigin);
    if (seconds !== null) {
      playerUrl.searchParams.set('t', `${seconds}s`);
      shareUrl.searchParams.set('t', `${seconds}s`);
    }
    if (autoplay.length) {
      playerUrl.searchParams.set('autoplay', autoplay[0]);
      shareUrl.searchParams.set('autoplay', autoplay[0]);
    }
    const playerHref = escapeHtml(playerUrl.href);
    const youtubeUrl = new URL('https://www.youtube.com/watch');
    youtubeUrl.searchParams.set('v', videoId);
    const oembedUrl = new URL('https://www.youtube.com/oembed');
    oembedUrl.searchParams.set('format', 'json');
    oembedUrl.searchParams.set('url', youtubeUrl.href);

    let metadata;
    try {
      const upstream = await fetch(oembedUrl, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
      if (!upstream.ok) throw new Error(`YouTube metadata returned HTTP ${upstream.status}`);
      metadata = await upstream.json();
      const thumbnail = new URL(metadata.thumbnail_url);
      if (typeof metadata.title !== 'string' || !metadata.title.trim()
        || thumbnail.protocol !== 'https:' || thumbnail.hostname !== 'i.ytimg.com') {
        throw new Error('YouTube metadata is missing a title or a valid thumbnail');
      }
    } catch (error) {
      console.error('Could not load YouTube share metadata.', error);
      return response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>ErAudio share unavailable</title>
<p>Could not load the video preview. <a href="${playerHref}">Open the video in ErAudio</a>.</p></html>`,
      502, request.method);
    }

    const title = escapeHtml(metadata.title);
    const author = typeof metadata.author_name === 'string' ? metadata.author_name.trim() : '';
    const description = escapeHtml(author ? `Listen to ${metadata.title} by ${author} in ErAudio.`
      : `Listen to ${metadata.title} in ErAudio.`);
    const image = escapeHtml(metadata.thumbnail_url);
    const canonical = escapeHtml(shareUrl.href);
    return response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | ErAudio</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${canonical}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="ErAudio">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${image}">
  <meta property="og:url" content="${canonical}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${image}">
</head>
<body>
  <p>Opening ErAudio. <a id="player-link" href="${playerHref}">Open the video</a>.</p>
  <script>location.replace(document.getElementById('player-link').href);</script>
</body>
</html>`, 200, request.method);
  },
};
