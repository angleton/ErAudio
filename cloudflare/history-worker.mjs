import { handleGithubWebhook, handleSalesforceSync, processGithubDeliveries } from './issue-sync.mjs';

const googleKeysUrl = 'https://www.googleapis.com/oauth2/v3/certs';
const googleTokenUrl = 'https://oauth2.googleapis.com/token';
const youtubeScope = 'https://www.googleapis.com/auth/youtube.readonly';
const videoId = /^[A-Za-z0-9_-]{11}$/;
const localFileId = /^file_[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const decode = (part) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const parse = (part) => JSON.parse(new TextDecoder().decode(decode(part)));
const encode = (text) => new TextEncoder().encode(text);
const pairToken = /^ers_([0-9a-f]{8})_([A-Za-z0-9_-]{43})$/;
const pairCode = /^([0-9a-f]{8})-([A-Za-z0-9_-]{22})$/;
let keys = [];
let keysUntil = 0;

async function pairingHash(token) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encode(token)));
  return btoa(String.fromCharCode(...digest.slice(0, 16))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Returns the parsed body, null when missing or invalid, or undefined when larger than limit.
async function readJson(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes));
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

async function verifyYoutubeChannel(accessToken, audience) {
  const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!info.ok) return null;
  const data = await info.json();
  if (data?.aud !== audience || !String(data?.scope ?? '').split(' ').includes(youtubeScope)) return null;
  const channels = await fetch('https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!channels.ok) return null;
  const channel = (await channels.json())?.items?.[0];
  if (typeof channel?.id !== 'string' || !channel.id) return null;
  const title = typeof channel.snippet?.title === 'string' ? channel.snippet.title.slice(0, 200) : '';
  return { id: channel.id, title };
}

async function authenticate(header, audiences, db, { nonce } = {}) {
  const token = /^Bearer ([\w.-]+)$/.exec(header || '')?.[1];
  if (!token || token.length > 8192) return null;
  const paired = pairToken.exec(token);
  if (paired) {
    const hash = `${paired[1]}-${await pairingHash(token)}`;
    const session = await db.prepare(`SELECT account, expires_at FROM history_paired_sessions
      WHERE token_hash = ? AND expires_at > ? AND revoked = 0`).bind(hash, Math.floor(Date.now() / 1000)).first();
    return session ? { account: session.account, email: '', paired: true, expiresAt: session.expires_at } : null;
  }
  const parts = token.split('.');
  let claims, alg, kid, signature;
  try {
    if (parts.length !== 3) return null;
    ({ alg, kid } = parse(parts[0]));
    claims = parse(parts[1]);
    signature = decode(parts[2]);
  } catch {
    return null;
  }
  if (alg !== 'RS256' || typeof kid !== 'string' || !claims
    || !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
    || !audiences.includes(claims.aud) || (nonce !== undefined && claims.nonce !== nonce)
    || typeof claims.sub !== 'string' || !/^[\w-]{1,255}$/.test(claims.sub)
    || !Number.isSafeInteger(claims.exp) || claims.exp <= Date.now() / 1000) return null;
  if (Date.now() >= keysUntil) {
    const response = await fetch(googleKeysUrl);
    if (!response.ok) throw new Error('Google signing keys unavailable');
    ({ keys } = await response.json());
    const seconds = Number(/max-age=(\d+)/i.exec(response.headers.get('Cache-Control') || '')?.[1] || 0);
    keysUntil = Date.now() + seconds * 1000;
  }
  const jwk = keys.find((key) => key.kid === kid && key.kty === 'RSA');
  if (!jwk) return null;
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  if (!await crypto.subtle.verify(algorithm, key, signature, encode(`${parts[0]}.${parts[1]}`))) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encode(claims.sub)));
  const account = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { account, email: claims.email_verified === true && typeof claims.email === 'string' ? claims.email : '',
    name: typeof claims.name === 'string' ? claims.name.slice(0, 200) : '' };
}

const nonnegative = (n) => Number.isFinite(n) && n >= 0;
const markersValid = (markers) => Array.isArray(markers)
  && markers.every((m) => m && nonnegative(m.start) && typeof m.title === 'string' && m.title.length <= 200);

function normalize(row, device) {
  const data = row?.data;
  if (typeof data?.videoId !== 'string' || (!videoId.test(data.videoId) && !localFileId.test(data.videoId))) return null;
  if (row.type === 'span' && nonnegative(data.start) && nonnegative(data.end) && data.end > data.start
    && nonnegative(data.playedAt)) {
    const { videoId, start, end, playedAt, playedUntil, sessionId, sessionStartedAt } = data;
    if ((playedUntil !== undefined && (!nonnegative(playedUntil) || playedUntil < playedAt))
      || ((sessionId !== undefined || sessionStartedAt !== undefined)
        && (typeof sessionId !== 'string' || !uuid.test(sessionId) || !nonnegative(sessionStartedAt)))) return null;
    const payload = { videoId, start, end, playedAt,
      ...(playedUntil !== undefined ? { playedUntil } : {}),
      ...(sessionId !== undefined ? { sessionId, sessionStartedAt } : {}) };
    return { key: `s:${videoId}:${start}:${playedAt}`, payload: JSON.stringify(payload), span: true };
  }
  if (row.type === 'video' && typeof data.title === 'string' && data.title.length <= 300
    && nonnegative(data.duration) && Number.isSafeInteger(data.plays) && data.plays >= 0
    && nonnegative(data.lastPlayed) && markersValid(data.chapters) && markersValid(data.timestamps)
    && (localFileId.test(data.videoId)
      ? ['mp3', 'wav'].includes(data.source) && !/[\\/]/.test(data.title) : data.source === undefined)) {
    const { videoId, title, duration, chapters, timestamps, plays, lastPlayed, source } = data;
    const clean = (markers) => markers.map(({ start, title }) => ({ start, title }));
    return { key: `v:${device}:${videoId}`, payload: JSON.stringify({
      videoId, title, duration, chapters: clean(chapters), timestamps: clean(timestamps), plays, lastPlayed,
      ...(source ? { source } : {}),
    }), span: false };
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/github-webhook' || url.pathname === '/salesforce-sync') {
      if (env.ISSUE_SYNC_ENABLED !== 'true') {
        return Response.json({ error: 'Issue sync is not enabled.' }, {
          status: 503,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      if (url.pathname === '/github-webhook') return handleGithubWebhook(request, env);
      return handleSalesforceSync(request, env);
    }
    const origin = request.headers.get('Origin');
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    const reply = (data, status = 200) => Response.json(data, { headers, status });
    const allowedOrigins = (env.APP_ORIGINS ?? env.APP_ORIGIN ?? '')
      .split(',').map((allowedOrigin) => allowedOrigin.trim()).filter(Boolean);
    if (!origin || !allowedOrigins.includes(origin)) return reply({ error: 'Origin not allowed.' }, 403);
    headers['Access-Control-Allow-Origin'] = origin;
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...headers, 'Access-Control-Allow-Methods': 'GET, POST, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Requested-With', 'Access-Control-Max-Age': '600',
      } });
    }
    if (!env.GOOGLE_CLIENT_ID || !env.HISTORY_DB) return reply({ error: 'Sync is not configured.' }, 503);
    try {
      if (request.method === 'GET' && url.pathname === '/pairing-time') {
        return reply({ now: Math.floor(Date.now() / 1000) });
      }
      if (url.pathname === '/issue-votes') {
        const voteIssues = (env.VOTE_ISSUES ?? '').split(',').map((value) => Number(value.trim()))
          .filter((issue) => Number.isSafeInteger(issue) && issue > 0);
        if (!voteIssues.length) return reply({ error: 'Issue voting is not enabled.' }, 503);
        const db = env.HISTORY_DB;
        if (request.method === 'GET') {
          const counts = Object.fromEntries(voteIssues.map((issue) => [issue, 0]));
          const { results } = await db.prepare(`SELECT issue_number, sum(weight) AS count FROM issue_votes
            WHERE issue_number IN (${voteIssues.map(() => '?').join(', ')}) GROUP BY issue_number`)
            .bind(...voteIssues).run();
          for (const row of results) counts[row.issue_number] = row.count;
          const voter = url.searchParams.get('voter');
          if (voter === null) return reply({ counts });
          if (!uuid.test(voter)) return reply({ error: 'Invalid voter.' }, 400);
          const { results: votes } = await db.prepare(`SELECT issue_number FROM issue_votes
            WHERE voter = ? ORDER BY issue_number`).bind(voter).run();
          return reply({ counts, voted: votes.map((row) => row.issue_number).filter((issue) => voteIssues.includes(issue)) });
        }
        if (request.method === 'POST') {
          if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
            return reply({ error: 'Invalid vote request.' }, 400);
          }
          const body = await readJson(request, 10240);
          if (body === undefined) return reply({ error: 'Vote request is too large.' }, 413);
          if (body === null) return reply({ error: 'Invalid vote request.' }, 400);
          const { issue, voter, google, youtube, githubSession } = body;
          if (!voteIssues.includes(issue) || typeof voter !== 'string' || !uuid.test(voter)) {
            return reply({ error: 'Invalid vote.' }, 400);
          }
          const now = Math.floor(Date.now() / 1000);
          let googleAccount = null, googleEmail = null, googleName = null;
          let youtubeChannel = null, youtubeTitle = null, githubId = null, githubLogin = null;
          if (google !== undefined) {
            if (typeof google !== 'string') return reply({ error: 'Invalid vote.' }, 400);
            const identity = await authenticate(`Bearer ${google}`, [env.GOOGLE_CLIENT_ID], db);
            if (!identity) return reply({ error: 'Google sign-in could not be verified.' }, 401);
            googleAccount = identity.account;
            googleEmail = identity.email || null;
            googleName = identity.name || null;
          }
          if (youtube !== undefined) {
            if (typeof youtube !== 'string' || youtube.length > 2048) return reply({ error: 'Invalid vote.' }, 400);
            const channel = await verifyYoutubeChannel(youtube, env.GOOGLE_CLIENT_ID);
            if (!channel) return reply({ error: 'YouTube access could not be verified.' }, 401);
            youtubeChannel = channel.id;
            youtubeTitle = channel.title || null;
          }
          if (githubSession !== undefined) {
            if (typeof githubSession !== 'string' || githubSession.length > 128) return reply({ error: 'Invalid vote.' }, 400);
            const session = await db.prepare(`SELECT github_id, github_login FROM vote_sessions
              WHERE token_hash = ? AND expires_at > ?`).bind(await pairingHash(githubSession), now).first();
            if (!session) return reply({ error: 'GitHub sign-in expired. Sign in again.' }, 401);
            ({ github_id: githubId, github_login: githubLogin } = session);
          }
          const weight = 1 + 3 * [googleAccount, youtubeChannel, githubId].filter((value) => value !== null).length;
          // One vote per issue for the browser and for each verified account.
          const conditions = ['voter = ?'];
          const params = [voter];
          if (googleAccount !== null) { conditions.push('google_account = ?'); params.push(googleAccount); }
          if (githubId !== null) { conditions.push('github_id = ?'); params.push(githubId); }
          if (youtubeChannel !== null) { conditions.push('youtube_channel = ?'); params.push(youtubeChannel); }
          const where = `issue_number = ? AND (${conditions.join(' OR ')})`;
          const { results: existing } = await db.prepare(`SELECT voter, weight FROM issue_votes WHERE ${where}`)
            .bind(issue, ...params).run();
          const mine = existing.find((row) => row.voter === voter);
          // A repeated identical vote toggles off; stronger credentials upgrade the vote in place.
          const voted = !(mine && weight <= mine.weight);
          const statements = [db.prepare(`DELETE FROM issue_votes WHERE ${where}`).bind(issue, ...params)];
          if (voted) {
            statements.push(db.prepare(`INSERT INTO issue_votes
              (issue_number, voter, voted_at, google_account, google_email, google_name,
               github_id, github_login, youtube_channel, youtube_title, weight)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
              .bind(issue, voter, now, googleAccount, googleEmail, googleName,
                githubId, githubLogin, youtubeChannel, youtubeTitle, weight));
          }
          statements.push(db.prepare(`INSERT INTO issue_vote_log
            (issue_number, voter, action, google_account, google_email, google_name,
             github_id, github_login, youtube_channel, youtube_title, weight, logged_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(issue, voter, voted ? 'vote' : 'unvote', googleAccount, googleEmail, googleName,
              githubId, githubLogin, youtubeChannel, youtubeTitle, weight, now));
          statements.push(db.prepare('SELECT coalesce(sum(weight), 0) AS count FROM issue_votes WHERE issue_number = ?')
            .bind(issue));
          const results = await db.batch(statements);
          return reply({ issue, count: results.at(-1).results[0].count, voted, weight });
        }
        return reply({ error: 'Not found.' }, 404);
      }
      if (request.method === 'POST' && url.pathname === '/github-session') {
        if (!env.GITHUB_OAUTH_CLIENT_ID || !env.GITHUB_OAUTH_CLIENT_SECRET) {
          return reply({ error: 'GitHub sign-in is not configured.' }, 503);
        }
        const body = await readJson(request, 1024);
        if (body === undefined) return reply({ error: 'Sign-in request is too large.' }, 413);
        const code = body?.code;
        if (typeof code !== 'string' || !code || code.length > 256) {
          return reply({ error: 'Invalid GitHub authorization code.' }, 400);
        }
        const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: env.GITHUB_OAUTH_CLIENT_ID, client_secret: env.GITHUB_OAUTH_CLIENT_SECRET, code,
          }),
          signal: AbortSignal.timeout(15000),
        });
        const accessToken = tokenResponse.ok ? (await tokenResponse.json())?.access_token : null;
        if (typeof accessToken !== 'string' || !accessToken) {
          return reply({ error: 'GitHub authorization could not be completed.' }, 401);
        }
        const userResponse = await fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json',
            'User-Agent': 'eraudio-issue-votes',
          },
          signal: AbortSignal.timeout(15000),
        });
        const user = userResponse.ok ? await userResponse.json() : null;
        if (!Number.isSafeInteger(user?.id) || typeof user?.login !== 'string' || !user.login) {
          return reply({ error: 'GitHub did not return a valid account.' }, 401);
        }
        const sessionToken = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
          .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const now = Math.floor(Date.now() / 1000);
        const expiresAt = now + 30 * 24 * 60 * 60;
        await env.HISTORY_DB.batch([
          env.HISTORY_DB.prepare('DELETE FROM vote_sessions WHERE expires_at <= ?').bind(now),
          env.HISTORY_DB.prepare(`INSERT INTO vote_sessions (token_hash, github_id, github_login, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?)`).bind(await pairingHash(sessionToken), user.id, user.login, now, expiresAt),
        ]);
        return reply({ token: sessionToken, login: user.login, expiresAt }, 201);
      }
      if (request.method === 'POST' && url.pathname === '/google-code') {
        if (!env.GOOGLE_CLIENT_SECRET) return reply({ error: 'Combined sign-in is not configured.' }, 503);
        if (request.headers.get('X-Requested-With') !== 'XmlHttpRequest'
          || !request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
          return reply({ error: 'Invalid authorization request.' }, 400);
        }
        const reader = request.body?.getReader();
        if (!reader) return reply({ error: 'Missing authorization code.' }, 400);
        const chunks = [];
        let length = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > 8192) {
            await reader.cancel();
            return reply({ error: 'Authorization request is too large.' }, 413);
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        let code;
        try { ({ code } = JSON.parse(new TextDecoder().decode(bytes))); } catch {
          return reply({ error: 'Invalid authorization request.' }, 400);
        }
        if (typeof code !== 'string' || !code || code.length > 4096) {
          return reply({ error: 'Invalid authorization code.' }, 400);
        }
        const response = await fetch(googleTokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
            redirect_uri: origin, grant_type: 'authorization_code',
          }),
          redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return reply({ error: 'Google authorization could not be completed.' }, 401);
        const tokens = await response.json();
        if (!tokens || typeof tokens.id_token !== 'string' || typeof tokens.access_token !== 'string' || !tokens.access_token
          || typeof tokens.scope !== 'string'
          || !await authenticate(`Bearer ${tokens.id_token}`, [env.GOOGLE_CLIENT_ID], env.HISTORY_DB)) {
          return reply({ error: 'Google did not return a valid sign-in.' }, 401);
        }
        return reply({ credential: tokens.id_token,
          accessToken: tokens.scope.split(/\s+/).includes(youtubeScope) ? tokens.access_token : null });
      }
      if (request.method === 'POST' && ['/desktop-google-code', '/desktop-google-refresh'].includes(url.pathname)) {
        if (origin !== 'https://tauri.localhost') return reply({ error: 'Desktop authorization is not available from this origin.' }, 403);
        if (!env.GOOGLE_DESKTOP_CLIENT_ID || !env.GOOGLE_DESKTOP_CLIENT_SECRET) {
          return reply({ error: 'Desktop sign-in is not configured.' }, 503);
        }
        if (request.headers.get('X-Requested-With') !== 'XmlHttpRequest'
          || !request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
          return reply({ error: 'Invalid authorization request.' }, 400);
        }
        const body = await readJson(request, 8192);
        if (body === undefined) return reply({ error: 'Authorization request is too large.' }, 413);
        if (!body) return reply({ error: 'Invalid authorization request.' }, 400);
        const exchanging = url.pathname === '/desktop-google-code';
        let parameters;
        if (exchanging) {
          let redirect;
          try { redirect = new URL(body.redirectUri); } catch { return reply({ error: 'Invalid desktop redirect.' }, 400); }
          if (typeof body.code !== 'string' || !body.code || body.code.length > 4096
            || typeof body.verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(body.verifier)
            || typeof body.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.nonce)
            || redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1'
            || !redirect.port || Number(redirect.port) < 1024 || redirect.pathname !== '/oauth/callback'
            || redirect.username || redirect.password || redirect.search || redirect.hash
            || redirect.href !== body.redirectUri) {
            return reply({ error: 'Invalid desktop authorization request.' }, 400);
          }
          parameters = { grant_type: 'authorization_code', code: body.code,
            code_verifier: body.verifier, redirect_uri: body.redirectUri };
        } else {
          if (typeof body.refreshToken !== 'string' || !body.refreshToken || body.refreshToken.length > 4096) {
            return reply({ error: 'Invalid desktop refresh request.' }, 400);
          }
          parameters = { grant_type: 'refresh_token', refresh_token: body.refreshToken };
        }
        const response = await fetch(googleTokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ ...parameters, client_id: env.GOOGLE_DESKTOP_CLIENT_ID,
            client_secret: env.GOOGLE_DESKTOP_CLIENT_SECRET }),
          redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return reply({ error: 'Desktop Google authorization could not be completed.' }, 401);
        const tokens = await response.json();
        if (!tokens || typeof tokens.id_token !== 'string' || !tokens.id_token.includes('.')
          || typeof tokens.access_token !== 'string' || !tokens.access_token
          || typeof tokens.scope !== 'string'
          || (tokens.refresh_token !== undefined && (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token))
          || !await authenticate(`Bearer ${tokens.id_token}`, [env.GOOGLE_DESKTOP_CLIENT_ID], env.HISTORY_DB,
            exchanging ? { nonce: body.nonce } : {})) {
          return reply({ error: 'Google did not return a valid desktop sign-in.' }, 401);
        }
        return reply({ credential: tokens.id_token,
          accessToken: tokens.scope.split(/\s+/).includes(youtubeScope) ? tokens.access_token : null,
          refreshToken: tokens.refresh_token ?? null });
      }
      const audiences = [env.GOOGLE_CLIENT_ID];
      if (env.GOOGLE_DESKTOP_CLIENT_ID) audiences.push(env.GOOGLE_DESKTOP_CLIENT_ID);
      const identity = await authenticate(request.headers.get('Authorization'), audiences, env.HISTORY_DB);
      if (!identity) return reply({ error: 'Sign in with Google again.' }, 401);
      const { account, email } = identity;
      const db = env.HISTORY_DB;
      if (request.method === 'POST' && url.pathname === '/paired-sessions') {
        if (identity.paired) return reply({ error: 'Approve sessions using Google sign-in on your trusted device.' }, 403);
        const reader = request.body?.getReader();
        if (!reader) return reply({ error: 'Missing pairing code.' }, 400);
        const chunks = [];
        let size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024) {
            await reader.cancel();
            return reply({ error: 'Pairing request is too large.' }, 413);
          }
          chunks.push(value);
        }
        let body;
        try {
          const text = chunks.map((chunk) => new TextDecoder().decode(chunk)).join('');
          body = JSON.parse(text);
        } catch {
          return reply({ error: 'Invalid pairing request.' }, 400);
        }
        const code = typeof body?.code === 'string' ? pairCode.exec(body.code) : null;
        const now = Math.floor(Date.now() / 1000);
        const codeExpiry = code ? parseInt(code[1], 16) : 0;
        if (!code || codeExpiry <= now || codeExpiry > now + 300) {
          return reply({ error: 'Invalid or expired pairing code.' }, 400);
        }
        const expiresAt = now + 8 * 60 * 60;
        const [, inserted] = await db.batch([
          db.prepare('DELETE FROM history_paired_sessions WHERE expires_at <= ?').bind(now),
          db.prepare(`INSERT INTO history_paired_sessions (token_hash, account, expires_at)
            SELECT ?, ?, ? WHERE (SELECT count(*) FROM history_paired_sessions
              WHERE account = ? AND expires_at > ? AND revoked = 0) < 10
            ON CONFLICT(token_hash) DO NOTHING RETURNING expires_at`)
            .bind(body.code, account, expiresAt, account, now),
        ]);
        if (!inserted.results.length) return reply({ error: 'Code already used or too many active sessions.' }, 409);
        return reply({ expiresAt }, 201);
      }
      if (request.method === 'DELETE' && url.pathname === '/paired-sessions') {
        if (identity.paired) return reply({ error: 'Manage sessions using Google sign-in on your trusted device.' }, 403);
        await db.prepare('UPDATE history_paired_sessions SET revoked = 1 WHERE account = ?').bind(account).run();
        return reply({ revoked: true });
      }
      if (request.method === 'DELETE' && url.pathname === '/paired-session') {
        if (!identity.paired) return reply({ error: 'This is not a shared-computer session.' }, 403);
        const token = request.headers.get('Authorization').slice('Bearer '.length);
        const match = pairToken.exec(token);
        await db.prepare('UPDATE history_paired_sessions SET revoked = 1 WHERE token_hash = ?')
          .bind(`${match[1]}-${await pairingHash(token)}`).run();
        return reply({ revoked: true });
      }
      if (request.method === 'GET' && url.pathname === '/state') {
        let state = await db.prepare('SELECT epoch, revision FROM history_accounts WHERE account = ?').bind(account).first();
        if (!state) {
          await db.prepare('INSERT OR IGNORE INTO history_accounts (account) VALUES (?)').bind(account).run();
          state = await db.prepare('SELECT epoch, revision FROM history_accounts WHERE account = ?').bind(account).first();
        }
        return reply({ account, email, ...state, periodHistory: true, localFiles: true,
          ...(identity.paired ? { paired: true, expiresAt: identity.expiresAt } : {}) });
      }
      if (request.method === 'GET' && url.pathname === '/rows') {
        const [epoch, from, until, id] = ['epoch', 'from', 'until', 'id']
          .map((key) => Number(url.searchParams.get(key)));
        if (![epoch, from, until, id].every((n) => Number.isSafeInteger(n) && n >= 0) || from > until) {
          return reply({ error: 'Invalid history cursor.' }, 400);
        }
        const [state, page] = await db.batch([
          db.prepare('SELECT epoch FROM history_accounts WHERE account = ?').bind(account),
          db.prepare(`SELECT id, revision, item_key, payload FROM history_rows
            WHERE account = ? AND (revision, id) > (?, ?) AND revision <= ?
            ORDER BY revision, id LIMIT 100`).bind(account, from, id, until),
        ]);
        if (state.results[0]?.epoch !== epoch) return reply({ error: 'History was cleared. Refresh sync.' }, 409);
        const rows = page.results.map(({ item_key, payload }) => ({ key: item_key, data: JSON.parse(payload) }))
          .filter(({ data }) => url.searchParams.get('localFiles') === '1' || !localFileId.test(data.videoId));
        const last = page.results.at(-1);
        return reply({ rows, next: page.results.length === 100 ? [last.revision, last.id] : null });
      }
      if (request.method === 'POST' && url.pathname === '/rows') {
        const reader = request.body?.getReader();
        if (!reader) return reply({ error: 'Missing history batch.' }, 400);
        const decoder = new TextDecoder();
        let text = '', size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024 * 1024) {
            await reader.cancel();
            return reply({ error: 'History batch is too large.' }, 413);
          }
          text += decoder.decode(value, { stream: true });
        }
        let body;
        try { body = JSON.parse(text + decoder.decode()); } catch {
          return reply({ error: 'Invalid history JSON.' }, 400);
        }
        const { device, epoch, rows } = body || {};
        if (typeof device !== 'string' || !uuid.test(device) || !Number.isSafeInteger(epoch) || epoch < 0
          || !Array.isArray(rows) || !rows.length || rows.length > 40) return reply({ error: 'Invalid history batch.' }, 400);
        const records = rows.map((row) => normalize(row, device));
        if (records.some((row) => !row)) return reply({ error: 'Invalid history record.' }, 400);
        const results = await db.batch([
          ...records.map(({ key, payload, span }) => db.prepare(`
            INSERT INTO history_rows (account, item_key, revision, payload)
            SELECT account, ?1, revision + 1, json(?2) FROM history_accounts WHERE account = ?3 AND epoch = ?4
            ON CONFLICT(account, item_key) DO UPDATE SET revision = excluded.revision, payload = ${span
              ? `json_patch(json_set(json_patch(history_rows.payload, excluded.payload),
                  '$.end', max(json_extract(history_rows.payload, '$.end'), json_extract(excluded.payload, '$.end'))),
                  CASE WHEN coalesce(json_extract(history_rows.payload, '$.playedUntil'),
                    json_extract(excluded.payload, '$.playedUntil')) IS NULL THEN '{}'
                  ELSE json_object('playedUntil', max(coalesce(json_extract(history_rows.payload, '$.playedUntil'), 0),
                    coalesce(json_extract(excluded.payload, '$.playedUntil'), 0))) END)`
              : `json_set(CASE WHEN json_extract(history_rows.payload, '$.lastPlayed') > json_extract(excluded.payload, '$.lastPlayed')
                  THEN history_rows.payload ELSE excluded.payload END, '$.plays',
                  max(json_extract(history_rows.payload, '$.plays'), json_extract(excluded.payload, '$.plays')))`}
          `).bind(key, payload, account, epoch)),
          db.prepare(`UPDATE history_accounts SET revision = revision + 1
            WHERE account = ? AND epoch = ? RETURNING revision`).bind(account, epoch),
        ]);
        if (!results.at(-1).results.length) return reply({ error: 'History was cleared. Refresh sync.' }, 409);
        return reply({ revision: results.at(-1).results[0].revision });
      }
      if (request.method === 'DELETE' && url.pathname === '/rows') {
        if (identity.paired) return reply({ error: 'Shared-computer sessions cannot clear account history.' }, 403);
        const epoch = Number(url.searchParams.get('epoch'));
        if (!url.searchParams.has('epoch') || !Number.isSafeInteger(epoch) || epoch < 0) {
          return reply({ error: 'Invalid history generation.' }, 400);
        }
        const includesLocalFiles = url.searchParams.get('localFiles') === '1' ? 1 : 0;
        const [removed, updated] = await db.batch([
          db.prepare(`DELETE FROM history_rows WHERE account = ?1
            AND EXISTS (SELECT 1 FROM history_accounts WHERE account = ?1 AND epoch = ?2)
            AND (?3 = 1 OR NOT EXISTS (SELECT 1 FROM history_rows
              WHERE account = ?1 AND substr(json_extract(payload, '$.videoId'), 1, 5) = 'file_'))`)
            .bind(account, epoch, includesLocalFiles),
          db.prepare(`UPDATE history_accounts SET epoch = epoch + 1, revision = revision + 1
            WHERE account = ?1 AND epoch = ?2
            AND (?3 = 1 OR NOT EXISTS (SELECT 1 FROM history_rows
              WHERE account = ?1 AND substr(json_extract(payload, '$.videoId'), 1, 5) = 'file_'))
            RETURNING epoch, revision`).bind(account, epoch, includesLocalFiles),
        ]);
        if (!updated.results.length) return reply({ error: 'History changed or includes local files. Update ErAudio and refresh sync before clearing it.' }, 409);
        return reply({ ...updated.results[0], removed: removed.meta.changes });
      }
      return reply({ error: 'Not found.' }, 404);
    } catch (error) {
      console.error('Listening history sync request failed:', error.name);
      return reply({ error: 'History service is temporarily unavailable.' }, 503);
    }
  },
  async scheduled(_controller, env) {
    if (env.ISSUE_SYNC_ENABLED !== 'true') return;
    try {
      await processGithubDeliveries(env);
    } catch (error) {
      console.error('GitHub issue delivery processing failed:', error.message);
    }
  },
};
