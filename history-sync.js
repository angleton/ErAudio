(() => {
  const spanKey = ({ videoId, start, playedAt }) => `s:${videoId}:${start}:${playedAt}`;
  const spanFields = ({ videoId, start, end, playedAt, playedUntil, sessionId, sessionStartedAt }) => ({
    videoId, start, end, playedAt,
    ...(playedUntil !== undefined ? { playedUntil } : {}),
    ...(sessionId !== undefined ? { sessionId, sessionStartedAt } : {}),
  });
  const videoFields = ({ videoId, title, duration, chapters, timestamps, plays, lastPlayed, source }) =>
    ({ videoId, title, duration, chapters, timestamps, plays, lastPlayed, ...(source ? { source } : {}) });

  async function createPairing(serverTime = Math.floor(Date.now() / 1000)) {
    if (!Number.isSafeInteger(serverTime) || serverTime < 0 || serverTime > 0xffffffff - 300) {
      throw new Error('Invalid pairing time from the history service.');
    }
    const expires = serverTime + 300;
    const prefix = expires.toString(16).padStart(8, '0');
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const base64url = (bytes) => btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const credential = `ers_${prefix}_${base64url(secret)}`;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential)));
    return { credential, code: `${prefix}-${base64url(digest.slice(0, 16))}`, expires };
  }

  function combine(rows, local, device) {
    const records = new Map(rows);
    for (const data of local.spans) {
      const key = spanKey(data);
      const remote = records.get(key);
      if (!remote) records.set(key, spanFields(data));
      else records.set(key, { ...remote, ...spanFields(data), end: Math.max(remote.end, data.end),
        ...(remote.playedUntil !== undefined || data.playedUntil !== undefined
          ? { playedUntil: Math.max(remote.playedUntil ?? 0, data.playedUntil ?? 0) } : {}) });
    }
    for (const data of local.videos) {
      const key = `v:${device}:${data.videoId}`;
      const remote = records.get(key);
      records.set(key, remote ? {
        ...(remote.lastPlayed > data.lastPlayed ? remote : data),
        plays: Math.max(remote.plays, data.plays),
      } : data);
    }
    const videos = new Map();
    const spans = [];
    for (const [key, data] of records) {
      if (key.startsWith('s:')) {
        spans.push(data);
        continue;
      }
      const previous = videos.get(data.videoId);
      if (!previous) videos.set(data.videoId, data);
      else {
        const [latest, older] = data.lastPlayed >= previous.lastPlayed ? [data, previous] : [previous, data];
        videos.set(data.videoId, {
          ...latest,
          title: latest.title || older.title,
          duration: latest.duration || older.duration,
          chapters: latest.chapters.length ? latest.chapters : older.chapters,
          timestamps: latest.timestamps.length ? latest.timestamps : older.timestamps,
          plays: previous.plays + data.plays,
        });
      }
    }
    return { videos: Array.from(videos.values()), spans };
  }

  class HistorySync {
    constructor(endpoint, token, device) {
      this.endpoint = endpoint;
      this.token = token;
      this.device = device;
      this.rows = new Map();
      this.revision = null;
    }

    async request(path, method = 'GET', body) {
      const response = await fetch(new URL(path, this.endpoint), {
        method, cache: 'no-store', credentials: 'omit', redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body,
      });
      if (!response.ok) {
        const error = new Error(`History service returned HTTP ${response.status}.`);
        error.status = response.status;
        throw error;
      }
      return response.json();
    }

    state() {
      return this.request('/state');
    }

    async pull({ epoch, revision, periodHistory, localFiles }) {
      this.periodHistory = periodHistory === true;
      const supportsLocalFiles = localFiles === true;
      const capabilityChanged = this.localFiles !== undefined && this.localFiles !== supportsLocalFiles;
      this.localFiles = supportsLocalFiles;
      if (!capabilityChanged && epoch === this.epoch && revision === this.revision) return;
      const current = !capabilityChanged && epoch === this.epoch;
      const rows = new Map(current ? this.rows : []);
      let cursor = [current ? this.revision ?? 0 : 0, Number.MAX_SAFE_INTEGER];
      do {
        const [from, id] = cursor;
        const page = await this.request(`/rows?epoch=${epoch}&from=${from}&until=${revision}&id=${id}${this.localFiles ? '&localFiles=1' : ''}`);
        for (const { key, data } of page.rows) rows.set(key, data);
        cursor = page.next;
      } while (cursor !== null);
      this.rows = rows;
      this.epoch = epoch;
      this.revision = revision;
    }

    async upload({ videos, spans }) {
      let batch = [];
      let size = 0;
      const localFilesUnavailable = !this.localFiles
        && [...videos, ...spans].some((item) => item.videoId.startsWith('file_'));
      const encoder = new TextEncoder();
      const send = async () => {
        await this.request('/rows', 'POST',
          `{"device":"${this.device}","epoch":${this.epoch},"rows":[${batch.join(',')}]}`);
        batch = [];
        size = 0;
      };
      const append = async (type, data) => {
        const json = JSON.stringify({ type, data });
        const bytes = encoder.encode(json).byteLength;
        if (bytes > 1000000) throw new Error('A listening history record is too large to sync.');
        if (batch.length >= 40 || size + bytes > 1000000) await send();
        batch.push(json);
        size += bytes;
      };
      for (const span of spans) {
        if (!this.localFiles && span.videoId.startsWith('file_')) continue;
        const { videoId, start, end, playedAt } = span;
        const data = this.periodHistory ? spanFields(span) : { videoId, start, end, playedAt };
        const remote = this.rows.get(spanKey(data));
        if (!remote || remote.end < end || (this.periodHistory
          && ((data.sessionId && !remote.sessionId) || (data.playedUntil ?? 0) > (remote.playedUntil ?? 0)))) {
          await append('span', data);
        }
      }
      for (const video of videos) {
        if (!this.localFiles && video.videoId.startsWith('file_')) continue;
        const data = videoFields(video);
        const remote = this.rows.get(`v:${this.device}:${data.videoId}`);
        if (!remote || remote.lastPlayed < data.lastPlayed || remote.plays < data.plays
          || (remote.lastPlayed === data.lastPlayed && JSON.stringify(videoFields(remote)) !== JSON.stringify(data))) {
          await append('video', data);
        }
      }
      const changed = batch.length > 0;
      if (changed) await send();
      if (localFilesUnavailable) {
        const error = new Error('Local-file history is saved on this device but cannot sync until the history service is updated.');
        error.code = 'LOCAL_FILES_UNSUPPORTED';
        throw error;
      }
      return changed;
    }

    clear() {
      return this.request(`/rows?epoch=${this.epoch}${this.localFiles ? '&localFiles=1' : ''}`, 'DELETE');
    }
  }

  const api = { HistorySync, combine, createPairing };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ErAudioHistorySync = api;
})();
