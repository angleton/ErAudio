// Local listening history: spans of video positions that were actually played, stored in IndexedDB.
// Chapters, timestamps and heat maps are derived from the spans when they are read.
(() => {
  const DB_NAME = 'eraudio-history';
  const MIN_SPAN_SECONDS = 5;
  const MERGE_GAP_SECONDS = 2;
  const MERGE_WINDOW_MS = 10 * 60 * 1000;
  const FLUSH_INTERVAL_MS = 15000;
  const EXPORT_TYPE = 'eraudio-listening-history';
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  const LOCAL_FILE_ID = /^file_[A-Za-z0-9_-]{43}$/;
  const validHistoryId = (id) => typeof id === 'string' && (VIDEO_ID.test(id) || LOCAL_FILE_ID.test(id));
  const SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  const UPDATE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  const UPDATE_CHECKPOINT_KEY = 'desktopUpdateCheckpoint';

  const round = (value) => Math.round(value * 10) / 10;

  function validUpdateVersion(version) {
    if (typeof version !== 'string' || version.length > 128) return false;
    const match = UPDATE_VERSION.exec(version);
    return Boolean(match && !match[4]?.split('.').some((part) => /^\d+$/.test(part) && part.length > 1 && part[0] === '0'));
  }

  function updatePlaybackSnapshot(playback) {
    if (playback === null) return null;
    const localFile = playback?.source === 'mp3' || playback?.source === 'wav';
    if (!playback || typeof playback.videoId !== 'string'
      || !(localFile ? LOCAL_FILE_ID : VIDEO_ID).test(playback.videoId)
      || (playback.source !== undefined && !localFile)
      || typeof playback.title !== 'string' || playback.title.length > 1000
      || (localFile && /[\\/]/.test(playback.title))
      || typeof playback.duration !== 'string' || playback.duration.length > 32
      || typeof playback.local !== 'boolean'
      || (localFile && playback.local)
      || !['paused', 'cued'].includes(playback.state)
      || !Number.isFinite(playback.position) || playback.position < 0
      || !Number.isFinite(playback.speed) || playback.speed <= 0) {
      throw new Error('The update playback checkpoint is invalid.');
    }
    return {
      videoId: playback.videoId, title: playback.title, duration: playback.duration, local: playback.local,
      state: playback.state, position: playback.position, speed: playback.speed,
      ...(localFile ? { source: playback.source } : {}),
    };
  }

  function overlap(span, start, end) {
    return Math.max(0, Math.min(span.end, end) - Math.max(span.start, start));
  }

  // Segments run from each marker to the next one, or to the end of the video.
  function buildSegments(markers, duration, spans = []) {
    const sorted = (markers || []).filter((marker) => Number.isFinite(marker.start) && marker.start >= 0)
      .slice().sort((a, b) => a.start - b.start);
    const spanEnd = spans.reduce((max, span) => Math.max(max, span.end), 0);
    const end = duration > 0 ? duration : spanEnd;
    if (!sorted.length) return end > 0 ? [{ start: 0, end, title: '' }] : [];
    const segments = sorted.map((marker, index) => ({
      start: marker.start,
      end: index + 1 < sorted.length ? sorted[index + 1].start : Math.max(end, marker.start + 1),
      title: marker.title || '',
    })).filter((segment) => segment.end > segment.start);
    if (sorted[0].start >= 1) segments.unshift({ start: 0, end: sorted[0].start, title: '', lead: true });
    return segments;
  }

  // A listen is a span that covers a meaningful part of the segment, so one long
  // listen through several segments counts once for each of them.
  function segmentStats(spans, segments) {
    return segments.map((segment) => {
      const length = segment.end - segment.start;
      const needed = Math.min(MIN_SPAN_SECONDS, length / 2);
      let seconds = 0;
      let listens = 0;
      spans.forEach((span) => {
        const covered = overlap(span, segment.start, segment.end);
        seconds += covered;
        if (covered > 0 && covered >= needed) listens += 1;
      });
      return { listens, seconds, coverage: length > 0 ? seconds / length : 0 };
    });
  }

  function periodStart(period, now) {
    const date = new Date(now);
    const year = date.getFullYear();
    const month = date.getMonth();
    const day = date.getDate();
    switch (period) {
      case 'today': return new Date(year, month, day).getTime();
      case 'week': return new Date(year, month, day - date.getDay()).getTime();
      case 'month': return new Date(year, month, 1).getTime();
      case 'year': return new Date(year, 0, 1).getTime();
      default: throw new Error('Invalid listening history period.');
    }
  }

  // Older spans have only a start time; newer ones also support approximate boundary splitting.
  function filterPeriod({ videos, spans }, period, now = Date.now()) {
    if (period === 'all') return { videos, spans };
    const start = periodStart(period, now);
    const selected = [];
    const sessions = new Map();
    const incomplete = new Set();
    for (const span of spans) {
      let filtered = span;
      if (Number.isFinite(span.playedUntil) && span.playedUntil > span.playedAt) {
        const from = Math.max(start, span.playedAt);
        const to = Math.min(now, span.playedUntil);
        if (to <= from) continue;
        const scale = (span.end - span.start) / (span.playedUntil - span.playedAt);
        filtered = { ...span, start: span.start + (from - span.playedAt) * scale,
          end: span.start + (to - span.playedAt) * scale };
      } else if (span.playedAt < start || span.playedAt > now) continue;
      selected.push(filtered);
      if (!span.sessionId) {
        incomplete.add(span.videoId);
      } else if (span.sessionStartedAt >= start && span.sessionStartedAt <= now) {
        if (!sessions.has(span.videoId)) sessions.set(span.videoId, new Set());
        sessions.get(span.videoId).add(span.sessionId);
      }
    }
    const ids = new Set(selected.map((span) => span.videoId));
    const byId = new Map(videos.map((video) => [video.videoId, video]));
    return {
      videos: Array.from(ids, (videoId) => ({
        ...byId.get(videoId), videoId, plays: sessions.get(videoId)?.size || 0,
        incompletePlays: incomplete.has(videoId),
      })),
      spans: selected,
    };
  }

  function spanFields(span) {
    const { videoId, start, end, playedAt, playedUntil, sessionId, sessionStartedAt } = span;
    return {
      videoId, start, end, playedAt,
      ...(playedUntil !== undefined ? { playedUntil } : {}),
      ...(sessionId !== undefined ? { sessionId, sessionStartedAt } : {}),
    };
  }

  function recentPlays({ videos, spans }) {
    const titles = new Map(videos.map((video) => [video.videoId, video.title]));
    const sources = new Map(videos.map((video) => [video.videoId, video.source]));
    const sessions = new Map();
    for (const span of spans) {
      // Older history cannot distinguish sessions, so retain each recorded range.
      const key = span.sessionId ? `${span.videoId}:${span.sessionId}`
        : `${span.videoId}:${span.start}:${span.playedAt}`;
      const previous = sessions.get(key);
      if (!previous || span.playedAt < previous.firstPlayedAt
        || (span.playedAt === previous.firstPlayedAt && span.start < previous.start)) {
        sessions.set(key, {
          key, videoId: span.videoId,
          title: titles.get(span.videoId) || (LOCAL_FILE_ID.test(span.videoId) ? 'Local audio file' : `YouTube video ${span.videoId}`),
          ...(LOCAL_FILE_ID.test(span.videoId) ? { source: sources.get(span.videoId) || 'file' } : {}),
          start: span.start, firstPlayedAt: span.playedAt,
          playedAt: span.sessionStartedAt ?? span.playedAt, legacy: !span.sessionId,
        });
      }
    }
    return Array.from(sessions.values()).sort((a, b) => b.playedAt - a.playedAt || a.key.localeCompare(b.key));
  }

  function heatBuckets(spans, duration, count) {
    const buckets = new Array(count).fill(0);
    if (!(duration > 0)) return buckets;
    const size = duration / count;
    spans.forEach((span) => {
      const first = Math.max(0, Math.floor(span.start / size));
      const last = Math.min(count - 1, Math.floor((span.end - 1e-9) / size));
      for (let i = first; i <= last; i += 1) buckets[i] += overlap(span, i * size, (i + 1) * size) / size;
    });
    return buckets;
  }

  // 0 is cold (no listening), 1 is the hottest part of the video.
  function heatColor(level) {
    if (!(level > 0)) return 'transparent';
    const clamped = Math.min(1, level);
    return `hsl(${Math.round(210 * (1 - clamped))} 90% ${Math.round(30 + (clamped * 20))}%)`;
  }

  function heatGradient(buckets) {
    const max = Math.max(...buckets, 0);
    if (!(max > 0)) return 'none';
    const size = 100 / buckets.length;
    const stops = buckets.map((value, i) => {
      const color = heatColor(value / max);
      return `${color} ${(i * size).toFixed(3)}% ${((i + 1) * size).toFixed(3)}%`;
    });
    return `linear-gradient(to right, ${stops.join(', ')})`;
  }

  function normalizeMarkers(markers) {
    if (!Array.isArray(markers)) return undefined;
    return markers.filter((marker) => marker && Number.isFinite(marker.start) && marker.start >= 0)
      .map((marker) => ({ start: round(marker.start), title: String(marker.title || '').slice(0, 200) }));
  }

  const request = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const transactionDone = (tx) => new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });

  class ListeningHistory {
    constructor(dbName = DB_NAME) {
      this.dbName = dbName;
      this.db = null;
      this.fileDb = null;
      this.available = false;
      this.persisted = false;
      this.queue = Promise.resolve();
      this.current = null;
      this.last = null;
      this.session = null;
      this.playbackGeneration = 0;
      this.checkpointGeneration = 0;
      this.onChange = null;
    }

    async init() {
      try {
        if (!globalThis.indexedDB) throw new Error('IndexedDB unavailable');
        this.db = await new Promise((resolve, reject) => {
          const open = indexedDB.open(this.dbName, 2);
          open.onupgradeneeded = (event) => {
            const db = open.result;
            if (event.oldVersion === 0) {
              db.createObjectStore('videos', { keyPath: 'videoId' });
              db.createObjectStore('spans', { keyPath: 'id', autoIncrement: true })
                .createIndex('videoId', 'videoId');
            }
            db.createObjectStore('settings');
          };
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
          open.onblocked = () => reject(new Error('Database blocked'));
        });
        this.fileDb = await new Promise((resolve, reject) => {
          const open = indexedDB.open(`${this.dbName}-local-files`, 1);
          open.onupgradeneeded = () => {
            const db = open.result;
            db.createObjectStore('videos', { keyPath: 'videoId' });
            db.createObjectStore('spans', { keyPath: 'id', autoIncrement: true })
              .createIndex('videoId', 'videoId');
          };
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
          open.onblocked = () => reject(new Error('Local-file database blocked'));
        });
        const versionChanged = () => {
          this.db.close();
          this.fileDb.close();
          this.available = false;
          this.onChange?.(null);
        };
        this.db.onversionchange = versionChanged;
        this.fileDb.onversionchange = versionChanged;
        this.available = true;
        // A browser permission prompt must not hold up history or sign-in.
        navigator.storage?.persist?.().then((granted) => {
          this.persisted = granted;
        }).catch((error) => console.warn('Could not request persistent history storage.', error));
      } catch (error) {
        this.db?.close();
        this.fileDb?.close();
        this.available = false;
        this.error = error;
      }
      return this.available;
    }

    enqueue(operation) {
      const run = this.queue.then(operation);
      this.queue = run.catch(() => {});
      return run;
    }

    closeDatabase() {
      this.db?.close();
      this.fileDb?.close();
      this.available = false;
    }

    getSpans(videoId) {
      return this.enqueue(async () => {
        if (!this.available) return [];
        const db = LOCAL_FILE_ID.test(videoId) ? this.fileDb : this.db;
        return request(db.transaction('spans').objectStore('spans').index('videoId').getAll(videoId));
      });
    }

    getAll() {
      return this.enqueue(async () => {
        if (!this.available) return { videos: [], spans: [] };
        const read = async (db) => {
          const tx = db.transaction(['videos', 'spans']);
          const [videos, spans] = await Promise.all([
            request(tx.objectStore('videos').getAll()),
            request(tx.objectStore('spans').getAll()),
          ]);
          return { videos, spans };
        };
        const [youtube, files] = await Promise.all([read(this.db), read(this.fileDb)]);
        return { videos: [...youtube.videos, ...files.videos], spans: [...youtube.spans, ...files.spans] };
      });
    }

    async getDeviceId() {
      const candidate = crypto.randomUUID();
      const tx = this.db.transaction('settings', 'readwrite');
      const done = transactionDone(tx);
      const store = tx.objectStore('settings');
      const existing = await request(store.get('deviceId'));
      if (!existing) store.put(candidate, 'deviceId');
      await done;
      return existing || candidate;
    }

    async writeVideo(meta, { incrementPlays = false, onlyIfExists = false } = {}) {
      const db = LOCAL_FILE_ID.test(meta.videoId) ? this.fileDb : this.db;
      const tx = db.transaction('videos', 'readwrite');
      const store = tx.objectStore('videos');
      const existing = await request(store.get(meta.videoId));
      if (!existing && onlyIfExists) return;
      const chapters = normalizeMarkers(meta.chapters);
      const timestamps = normalizeMarkers(meta.timestamps);
      const source = meta.source || existing?.source;
      if (LOCAL_FILE_ID.test(meta.videoId) && !['mp3', 'wav'].includes(source)) {
        throw new Error('Local-file history requires a supported audio format.');
      }
      if (LOCAL_FILE_ID.test(meta.videoId) && /[\\/]/.test(meta.title || existing?.title || '')) {
        throw new Error('Local-file history cannot contain a file path.');
      }
      store.put({
        videoId: meta.videoId,
        title: String(meta.title || existing?.title || '').slice(0, 300),
        ...(LOCAL_FILE_ID.test(meta.videoId) ? { source } : {}),
        duration: meta.duration > 0 ? round(meta.duration) : (existing?.duration || 0),
        chapters: chapters ?? existing?.chapters ?? [],
        timestamps: timestamps ?? existing?.timestamps ?? [],
        plays: (existing?.plays || 0) + (incrementPlays ? 1 : 0),
        lastPlayed: Date.now(),
      });
      await transactionDone(tx);
    }

    updateVideoMeta(meta) {
      return this.enqueue(async () => {
        if (this.available) await this.writeVideo(meta, { onlyIfExists: true });
      });
    }

    // Writes or extends a span. The span object is shared, so queued writes stay consistent.
    flushSpan(span) {
      if (!this.available || span.end - span.start < MIN_SPAN_SECONDS) return Promise.resolve();
      return this.enqueue(async () => {
        const record = spanFields({ ...span, start: round(span.start), end: round(span.end),
          sessionId: span.session.id, sessionStartedAt: span.session.startedAt });
        const db = LOCAL_FILE_ID.test(span.videoId) ? this.fileDb : this.db;
        const tx = db.transaction('spans', 'readwrite');
        const store = tx.objectStore('spans');
        if (span.id === undefined) span.id = await request(store.add(record));
        else store.put({ ...record, id: span.id });
        await transactionDone(tx);
        const countPlay = !span.session.counted;
        if (countPlay) span.session.counted = true;
        const meta = span.getMeta?.();
        if (meta || countPlay) {
          await this.writeVideo(meta || { videoId: span.videoId }, { incrementPlays: countPlay });
        }
        this.onChange?.(span.videoId);
      }).catch((error) => {
        this.available = false;
        this.error = error;
        this.onChange?.(span.videoId);
      });
    }

    // Called repeatedly while a video is loaded. Position is in video seconds, so speed changes need no handling.
    update({ videoId, position, playing, rate = 1, getMeta, now = Date.now() }) {
      if (!this.available) return;
      if (!playing || !videoId || !Number.isFinite(position)) {
        const span = this.current;
        if (!playing && span && span.videoId === videoId && Number.isFinite(position)) {
          const elapsed = Math.max(0, (now - span.lastTick) / 1000);
          const expected = span.end + (elapsed * rate);
          if (position >= span.end && Math.abs(position - expected) <= Math.max(1.5, (elapsed * rate * 0.5) + 1)) {
            span.end = position;
            span.lastTick = now;
            span.playedUntil = Math.max(span.playedAt, now);
            if (getMeta) span.getMeta = getMeta;
          }
        }
        this.close(now);
        return;
      }
      const span = this.current;
      if (span && span.videoId === videoId) {
        const elapsed = Math.max(0, (now - span.lastTick) / 1000);
        const expected = span.end + (elapsed * rate);
        if (Math.abs(position - expected) > Math.max(1.5, (elapsed * rate * 0.5) + 1)) {
          this.close(now);
          this.start(videoId, position, getMeta, now);
          return;
        }
        span.end = Math.max(span.end, position);
        span.lastTick = now;
        span.playedUntil = Math.max(span.playedAt, now);
        span.getMeta = getMeta;
        if (now - span.lastFlush >= FLUSH_INTERVAL_MS) {
          span.lastFlush = now;
          this.flushSpan(span);
        }
        return;
      }
      this.close(now);
      this.start(videoId, position, getMeta, now);
    }

    start(videoId, position, getMeta, now) {
      this.playbackGeneration += 1;
      this.checkpointGeneration += 1;
      if (videoId !== this.session?.videoId) {
        this.session = { videoId, counted: false, id: crypto.randomUUID(), startedAt: now };
      }
      const last = this.last;
      this.last = null;
      // Resuming right where the previous span ended (pause/resume, buffering) continues that span.
      if (last && last.videoId === videoId && now - last.endedAt <= MERGE_WINDOW_MS
        && position >= last.end - MERGE_GAP_SECONDS && position <= last.end + MERGE_GAP_SECONDS) {
        last.end = Math.max(position, last.end);
        last.lastTick = now;
        last.lastFlush = now;
        last.getMeta = getMeta;
        this.current = last;
        return;
      }
      this.current = {
        videoId, start: position, end: position, playedAt: now, lastTick: now, lastFlush: now, getMeta,
        playedUntil: now,
        // Queued writes can finish after this playback session has ended.
        session: this.session,
      };
    }

    close(now = Date.now()) {
      const span = this.current;
      if (!span) return;
      this.current = null;
      span.endedAt = now;
      this.last = span;
      this.flushSpan(span);
    }

    flushCurrent() {
      if (this.current) {
        this.current.lastFlush = Date.now();
        this.flushSpan(this.current);
      }
    }

    async prepareUpdateCheckpoint() {
      if (!this.available) throw new Error('Listening history storage is unavailable.');
      if (this.current) throw new Error('Pause playback before preparing an update.');
      const generation = this.playbackGeneration;
      const checkpointGeneration = this.checkpointGeneration;
      await this.queue;
      if (!this.available) throw new Error('Could not save listening history before the update.');
      if (this.current || this.playbackGeneration !== generation) {
        throw new Error('Playback resumed while preparing the update.');
      }
      if (this.checkpointGeneration !== checkpointGeneration) {
        throw new Error('Listening history changed while preparing the update.');
      }
      if (!this.session) return { dbName: this.dbName, session: null, last: null };
      const { videoId, id, startedAt, counted } = this.session;
      const last = this.last;
      return {
        dbName: this.dbName,
        session: { videoId, id, startedAt, counted },
        last: last ? {
          videoId: last.videoId, start: last.start, end: last.end, playedAt: last.playedAt,
          playedUntil: last.playedUntil, endedAt: last.endedAt,
          ...(last.id === undefined ? {} : { id: last.id }),
        } : null,
      };
    }

    async restoreUpdateCheckpoint(checkpoint) {
      if (!this.available) throw new Error('Listening history storage is unavailable.');
      if (this.current || this.last || this.session) throw new Error('Listening history is already active.');
      if (!checkpoint || checkpoint.dbName !== this.dbName) throw new Error('The update belongs to a different history account.');
      const generation = this.checkpointGeneration;
      const { session, last } = checkpoint;
      if (session === null && last === null) return;
      if (!session || !validHistoryId(session.videoId)
        || typeof session.id !== 'string' || !SESSION_ID.test(session.id)
        || !Number.isFinite(session.startedAt) || session.startedAt < 0 || typeof session.counted !== 'boolean'
        || !last || last.videoId !== session.videoId || !Number.isFinite(last.start) || last.start < 0
        || !Number.isFinite(last.end) || last.end < last.start
        || !Number.isFinite(last.playedAt) || last.playedAt < 0
        || !Number.isFinite(last.playedUntil) || last.playedUntil < last.playedAt
        || !Number.isFinite(last.endedAt) || last.endedAt < last.playedAt
        || (last.id !== undefined && (!Number.isSafeInteger(last.id) || last.id < 1))) {
        throw new Error('The update listening-history checkpoint is invalid.');
      }
      await this.enqueue(async () => {
        const db = LOCAL_FILE_ID.test(session.videoId) ? this.fileDb : this.db;
        const tx = db.transaction(['videos', 'spans']);
        const [video, spans] = await Promise.all([
          request(tx.objectStore('videos').get(session.videoId)),
          request(tx.objectStore('spans').index('videoId').getAll(session.videoId)),
        ]);
        const sessionSpans = spans.filter((span) => span.sessionId === session.id);
        const saved = sessionSpans.find((span) => span.id === last.id);
        if (session.counted !== (sessionSpans.length > 0)
          || (session.counted && (!video || !(video.plays > 0)))
          || (last.id === undefined && last.end - last.start >= MIN_SPAN_SECONDS)
          || (last.id !== undefined && (!saved || saved.start !== round(last.start)
            || saved.end !== round(last.end) || saved.playedAt !== last.playedAt))) {
          throw new Error('The saved listening history no longer matches the update checkpoint.');
        }
      });
      if (!this.available || this.current || this.last || this.session || this.checkpointGeneration !== generation) {
        throw new Error('Listening history changed while restoring the update.');
      }
      this.session = { ...session };
      this.last = { ...last, session: this.session };
    }

    async saveUpdateCheckpoint(version, playback) {
      if (!validUpdateVersion(version)) {
        throw new Error('The update version is invalid.');
      }
      const snapshot = updatePlaybackSnapshot(playback);
      const generation = this.checkpointGeneration;
      const session = this.session;
      const last = this.last;
      const checkpoint = await this.prepareUpdateCheckpoint();
      if (checkpoint.session && checkpoint.session.videoId !== snapshot?.videoId) {
        throw new Error('Playback and listening history do not match for the update.');
      }
      const changed = () => !this.available || this.current || this.checkpointGeneration !== generation
        || this.session !== session || this.last !== last;
      const saved = { id: crypto.randomUUID(), version, playback: snapshot, checkpoint };
      return this.enqueue(async () => {
        if (changed()) throw new Error('Listening history changed while saving the update checkpoint.');
        const tx = this.db.transaction('settings', 'readwrite');
        const done = transactionDone(tx);
        tx.objectStore('settings').put(saved, UPDATE_CHECKPOINT_KEY);
        await done;
        if (changed()) {
          const cleanup = this.db.transaction('settings', 'readwrite');
          const cleanupDone = transactionDone(cleanup);
          const store = cleanup.objectStore('settings');
          const existing = await request(store.get(UPDATE_CHECKPOINT_KEY));
          if (existing?.id === saved.id) store.delete(UPDATE_CHECKPOINT_KEY);
          await cleanupDone;
          throw new Error('Listening history changed while saving the update checkpoint.');
        }
        return saved.id;
      });
    }

    async loadUpdateCheckpoint(version) {
      if (!validUpdateVersion(version)) {
        throw new Error('The update version is invalid.');
      }
      return this.enqueue(async () => {
        if (!this.available) throw new Error('Listening history storage is unavailable.');
        const saved = await request(this.db.transaction('settings').objectStore('settings').get(UPDATE_CHECKPOINT_KEY));
        if (saved === undefined) return null;
        if (!saved || typeof saved.id !== 'string' || !SESSION_ID.test(saved.id)
          || !validUpdateVersion(saved.version)
          || !saved.checkpoint || saved.checkpoint.dbName !== this.dbName) {
          throw new Error('The saved update checkpoint is invalid.');
        }
        if (saved.version !== version) return null;
        const playback = updatePlaybackSnapshot(saved.playback);
        if (saved.checkpoint.session && saved.checkpoint.session.videoId !== playback?.videoId) {
          throw new Error('Playback and listening history do not match for the update.');
        }
        return { id: saved.id, version: saved.version, playback, checkpoint: saved.checkpoint };
      });
    }

    async discardUpdateCheckpoint(id) {
      if (typeof id !== 'string' || !SESSION_ID.test(id)) throw new Error('The update checkpoint ID is invalid.');
      return this.enqueue(async () => {
        if (!this.available) throw new Error('Listening history storage is unavailable.');
        const tx = this.db.transaction('settings', 'readwrite');
        const done = transactionDone(tx);
        const store = tx.objectStore('settings');
        const saved = await request(store.get(UPDATE_CHECKPOINT_KEY));
        if (saved?.id === id) store.delete(UPDATE_CHECKPOINT_KEY);
        await done;
      });
    }

    // Ends the playback session (video finished or stopped) so replaying it counts as a new play.
    endSession() {
      this.checkpointGeneration += 1;
      this.close();
      this.last = null;
      this.session = null;
    }

    clear({ preserveLocalFiles = false } = {}) {
      this.checkpointGeneration += 1;
      this.current = null;
      this.last = null;
      this.session = null;
      return this.enqueue(async () => {
        if (!this.available) return;
        const tx = this.db.transaction(['videos', 'spans', 'settings'], 'readwrite');
        tx.objectStore('videos').clear();
        tx.objectStore('spans').clear();
        tx.objectStore('settings').delete(UPDATE_CHECKPOINT_KEY);
        await transactionDone(tx);
        if (!preserveLocalFiles) {
          const files = this.fileDb.transaction(['videos', 'spans'], 'readwrite');
          files.objectStore('videos').clear();
          files.objectStore('spans').clear();
          await transactionDone(files);
        }
        this.onChange?.(null);
      });
    }

    static exportSnapshot({ videos, spans }) {
      return {
        app: 'ErAudio',
        type: EXPORT_TYPE,
        version: [...videos, ...spans].some((entry) => LOCAL_FILE_ID.test(entry.videoId)) ? 2 : 1,
        exportedAt: new Date().toISOString(),
        videos,
        spans: spans.map(spanFields),
      };
    }

    async exportData() {
      return ListeningHistory.exportSnapshot(await this.getAll());
    }

    // Merges an export into the existing history, skipping spans that are already stored.
    async importData(data) {
      if (!data || data.type !== EXPORT_TYPE || ![1, 2].includes(data.version)
        || !Array.isArray(data.videos) || !Array.isArray(data.spans)) {
        throw new Error('This file is not an ErAudio listening history export.');
      }
      const spans = data.spans.map((span) => {
        if (!span || !validHistoryId(span.videoId) || (data.version === 1 && LOCAL_FILE_ID.test(span.videoId))
          || !Number.isFinite(span.start) || !Number.isFinite(span.end)
          || span.start < 0 || span.end <= span.start || !Number.isFinite(span.playedAt)) {
          throw new Error('The listening history file contains invalid entries. Nothing was imported.');
        }
        if ((span.playedUntil !== undefined && (!Number.isFinite(span.playedUntil) || span.playedUntil < span.playedAt))
          || ((span.sessionId !== undefined || span.sessionStartedAt !== undefined)
            && (!SESSION_ID.test(span.sessionId) || !Number.isFinite(span.sessionStartedAt) || span.sessionStartedAt < 0))) {
          throw new Error('The listening history file contains invalid entries. Nothing was imported.');
        }
        return spanFields({ ...span, start: round(span.start), end: round(span.end) });
      });
      const videos = data.videos.map((video) => {
        if (!video || !validHistoryId(video.videoId) || (data.version === 1 && LOCAL_FILE_ID.test(video.videoId))
          || (LOCAL_FILE_ID.test(video.videoId)
            && (!['mp3', 'wav'].includes(video.source) || /[\\/]/.test(video.title || '')))) {
          throw new Error('The listening history file contains invalid entries. Nothing was imported.');
        }
        return {
          videoId: video.videoId,
          ...(LOCAL_FILE_ID.test(video.videoId) ? { source: video.source } : {}),
          title: String(video.title || '').slice(0, 300),
          duration: Number.isFinite(video.duration) && video.duration > 0 ? round(video.duration) : 0,
          chapters: normalizeMarkers(video.chapters) || [],
          timestamps: normalizeMarkers(video.timestamps) || [],
          plays: Number.isInteger(video.plays) && video.plays > 0 ? video.plays : 0,
          lastPlayed: Number.isFinite(video.lastPlayed) ? video.lastPlayed : 0,
        };
      });
      return this.enqueue(async () => {
        if (!this.available) throw new Error('Listening history storage is unavailable.');
        const merge = async (db, selectedVideos, selectedSpans) => {
          const tx = db.transaction(['videos', 'spans'], 'readwrite');
          const spanStore = tx.objectStore('spans');
          const videoStore = tx.objectStore('videos');
          const keyOf = (span) => `${span.videoId}|${span.start}|${span.playedAt}`;
          const known = new Map((await request(spanStore.getAll())).map((span) => [keyOf(span), span]));
          let added = 0;
          for (const span of selectedSpans) {
            const previous = known.get(keyOf(span));
            if (!previous) {
              const id = await request(spanStore.add(span));
              known.set(keyOf(span), { ...span, id });
              added += 1;
            } else if (span.end > previous.end || (span.sessionId && !previous.sessionId)
              || (span.playedUntil !== undefined && span.playedUntil > (previous.playedUntil ?? -1))) {
              const merged = { ...previous, ...span, end: Math.max(previous.end, span.end),
                ...(previous.playedUntil !== undefined || span.playedUntil !== undefined
                  ? { playedUntil: Math.max(previous.playedUntil ?? 0, span.playedUntil ?? 0) } : {}) };
              known.set(keyOf(span), merged);
              spanStore.put(merged);
            }
          }
          for (const video of selectedVideos) {
            const existing = await request(videoStore.get(video.videoId));
            videoStore.put(existing ? {
              ...video,
              title: video.title || existing.title,
              duration: video.duration || existing.duration,
              chapters: video.chapters.length ? video.chapters : existing.chapters,
              timestamps: video.timestamps.length ? video.timestamps : existing.timestamps,
              plays: Math.max(video.plays, existing.plays || 0),
              lastPlayed: Math.max(video.lastPlayed, existing.lastPlayed || 0),
            } : video);
          }
          await transactionDone(tx);
          return added;
        };
        let added = 0;
        for (const [db, local] of [[this.db, false], [this.fileDb, true]]) {
          const selectedVideos = videos.filter((video) => LOCAL_FILE_ID.test(video.videoId) === local);
          const selectedSpans = spans.filter((span) => LOCAL_FILE_ID.test(span.videoId) === local);
          if (selectedVideos.length || selectedSpans.length) {
            added += await merge(db, selectedVideos, selectedSpans);
          }
        }
        this.onChange?.(null);
        return { spans: added, videos: videos.length };
      });
    }
  }

  const api = {
    ListeningHistory,
    MIN_SPAN_SECONDS,
    buildSegments,
    segmentStats,
    heatBuckets,
    heatColor,
    heatGradient,
    filterPeriod,
    spanFields,
    recentPlays,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ErAudioHistory = api;
})();
