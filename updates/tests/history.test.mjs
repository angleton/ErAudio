import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

test('update checkpoints preserve listening history', async (t) => {
  const historyScript = await readFile(new URL('../../history.js', import.meta.url));
  const server = createServer((request, response) => {
    if (request.url === '/history.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(historyScript);
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<script src="/history.js"></script>');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = `http://127.0.0.1:${server.address().port}`;

  await t.test('a confirmed pause records the final position but not a seek', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-pause-position');
        await history.init();
        const videoId = 'abcdefghijk';
        const now = Date.now() - 6000;
        history.update({ videoId, position: 0, playing: true, now });
        history.update({ videoId, position: 4.9, playing: true, now: now + 4900 });
        history.update({ videoId, position: 5.1, playing: false, now: now + 5100 });
        const checkpoint = await history.prepareUpdateCheckpoint();
        const recorded = await history.getAll();
        history.endSession();
        history.update({ videoId, position: 10, playing: true, now: now + 5200 });
        history.update({ videoId, position: 80, playing: false, now: now + 5300 });
        const afterSeek = await history.prepareUpdateCheckpoint();
        history.closeDatabase();
        return { checkpoint, recorded, afterSeek };
      });
      assert.equal(result.checkpoint.last.end, 5.1);
      assert.equal(result.recorded.videos[0].plays, 1);
      assert.equal(result.recorded.spans[0].end, 5.1);
      assert.equal(result.afterSeek.last.end, 10);
    } finally {
      await page.close();
    }
  });

  await t.test('local-file history exports and imports without changing legacy exports', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const source = new ErAudioHistory.ListeningHistory('local-file-export');
        const destination = new ErAudioHistory.ListeningHistory('local-file-import');
        await source.init();
        await destination.init();
        const fileId = `file_${'A'.repeat(43)}`;
        const legacy = ErAudioHistory.ListeningHistory.exportSnapshot({ videos: [], spans: [] });
        const input = {
          type: 'eraudio-listening-history', version: 2,
          videos: [{ videoId: fileId, title: 'tone.mp3', source: 'mp3', duration: 12,
            chapters: [], timestamps: [], plays: 1, lastPlayed: 100 }],
          spans: [{ videoId: fileId, start: 0, end: 10, playedAt: 100 }],
        };
        await source.importData(input);
        const exported = await source.exportData();
        await destination.importData(exported);
        const restored = await destination.getAll();
        const legacyError = await destination.importData({ ...input, version: 1 })
          .then(() => null, (error) => error.message);
        const pathError = await destination.importData({
          ...input, videos: [{ ...input.videos[0], title: 'C:\\private\\tone.mp3' }],
        }).then(() => null, (error) => error.message);
        source.db.close();
        destination.db.close();
        return { legacy, exported, restored, legacyError, pathError };
      });
      assert.equal(result.legacy.version, 1);
      assert.equal(result.exported.version, 2);
      assert.equal(result.restored.videos[0].source, 'mp3');
      assert.equal(result.restored.spans[0].end, 10);
      assert.match(result.legacyError, /invalid entries/i);
      assert.match(result.pathError, /invalid entries/i);
    } finally {
      await page.close();
    }
  });

  await t.test('older clients see only YouTube history and cannot erase local-file history', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('rollback-history');
        await history.init();
        const fileId = `file_${'A'.repeat(43)}`;
        const youtubeId = 'abcdefghijk';
        await history.importData({
          type: 'eraudio-listening-history', version: 2,
          videos: [
            { videoId: fileId, title: 'tone.wav', source: 'wav' },
            { videoId: youtubeId, title: 'YouTube' },
          ],
          spans: [
            { videoId: fileId, start: 0, end: 10, playedAt: 100 },
            { videoId: youtubeId, start: 0, end: 10, playedAt: 100 },
          ],
        });
        history.closeDatabase();
        const legacyDb = await new Promise((resolve, reject) => {
          const open = indexedDB.open('rollback-history', 2);
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const tx = legacyDb.transaction(['videos', 'spans'], 'readwrite');
        const legacyVideos = await new Promise((resolve, reject) => {
          const req = tx.objectStore('videos').getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        tx.objectStore('videos').clear();
        tx.objectStore('spans').clear();
        await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
        legacyDb.close();
        const updated = new ErAudioHistory.ListeningHistory('rollback-history');
        await updated.init();
        const restored = await updated.getAll();
        await updated.clear({ preserveLocalFiles: true });
        const preserved = await updated.getAll();
        await updated.clear();
        const cleared = await updated.getAll();
        updated.closeDatabase();
        return { legacyVideos, restored, preserved, cleared };
      });
      assert.deepEqual(result.legacyVideos.map((entry) => entry.videoId), ['abcdefghijk']);
      assert.equal(result.restored.videos[0].source, 'wav');
      assert.equal(result.restored.spans.length, 1);
      assert.equal(result.preserved.videos[0].source, 'wav');
      assert.deepEqual(result.cleared, { videos: [], spans: [] });
    } finally {
      await page.close();
    }
  });

  await t.test('a counted play resumes without losing time or counting twice', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const meta = () => ({ videoId, title: 'Update test' });
        const start = Date.now() - 9000;
        const before = new ErAudioHistory.ListeningHistory('update-counted');
        await before.init();
        before.update({ videoId, position: 0, playing: true, getMeta: meta, now: start });
        before.update({ videoId, position: 8, playing: true, getMeta: meta, now: start + 8000 });
        before.close(start + 8000);
        const checkpoint = await before.prepareUpdateCheckpoint();
        before.db.close();

        const after = new ErAudioHistory.ListeningHistory('update-counted');
        await after.init();
        await after.restoreUpdateCheckpoint(checkpoint);
        after.update({ videoId, position: 8, playing: true, getMeta: meta, now: start + 9000 });
        after.update({ videoId, position: 13, playing: true, getMeta: meta, now: start + 14000 });
        after.close(start + 14000);
        const history = await after.getAll();
        after.db.close();
        return { checkpoint, history };
      });
      assert.equal(result.checkpoint.session.counted, true);
      assert.equal(result.history.videos[0].plays, 1);
      assert.deepEqual(result.history.spans.map(({ start, end }) => [start, end]), [[0, 13]]);
      assert.equal(result.history.spans[0].sessionId, result.checkpoint.session.id);
    } finally {
      await page.close();
    }
  });

  await t.test('a short unflushed listen continues after restart', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const meta = () => ({ videoId });
        const start = Date.now() - 4000;
        const before = new ErAudioHistory.ListeningHistory('update-short');
        await before.init();
        before.update({ videoId, position: 0, playing: true, getMeta: meta, now: start });
        before.update({ videoId, position: 3, playing: true, getMeta: meta, now: start + 3000 });
        before.close(start + 3000);
        const checkpoint = await before.prepareUpdateCheckpoint();
        const prior = await before.getAll();
        before.db.close();

        const after = new ErAudioHistory.ListeningHistory('update-short');
        await after.init();
        await after.restoreUpdateCheckpoint(checkpoint);
        after.update({ videoId, position: 3, playing: true, getMeta: meta, now: start + 4000 });
        after.update({ videoId, position: 8, playing: true, getMeta: meta, now: start + 9000 });
        after.close(start + 9000);
        const history = await after.getAll();
        after.db.close();
        return { checkpoint, prior, history };
      });
      assert.equal(result.checkpoint.session.counted, false);
      assert.equal(result.prior.spans.length, 0);
      assert.equal(result.history.videos[0].plays, 1);
      assert.deepEqual(result.history.spans.map(({ start, end }) => [start, end]), [[0, 8]]);
    } finally {
      await page.close();
    }
  });

  await t.test('update preparation fails safely on storage errors, playback, or a different account', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const now = Date.now() - 10000;
        const source = new ErAudioHistory.ListeningHistory('update-source');
        await source.init();
        source.update({ videoId, position: 0, playing: true, now });
        let playingError;
        try { await source.prepareUpdateCheckpoint(); } catch (error) { playingError = error.message; }
        source.update({ videoId, position: 8, playing: true, now: now + 8000 });
        source.close(now + 8000);
        const checkpoint = await source.prepareUpdateCheckpoint();

        const other = new ErAudioHistory.ListeningHistory('update-other-account');
        await other.init();
        let accountError;
        try { await other.restoreUpdateCheckpoint(checkpoint); } catch (error) { accountError = error.message; }
        other.db.close();

        const sameAccount = new ErAudioHistory.ListeningHistory('update-source');
        await sameAccount.init();
        const stale = structuredClone(checkpoint);
        stale.last.id += 1000;
        let staleError;
        try { await sameAccount.restoreUpdateCheckpoint(stale); } catch (error) { staleError = error.message; }
        sameAccount.db.close();

        source.db.close();
        source.update({ videoId, position: 8, playing: true, now: now + 9000 });
        source.update({ videoId, position: 15, playing: true, now: now + 16000 });
        source.close(now + 16000);
        let storageError;
        try { await source.prepareUpdateCheckpoint(); } catch (error) { storageError = error.message; }
        return { playingError, accountError, staleError, storageError };
      });
      assert.match(result.playingError, /pause playback/i);
      assert.match(result.accountError, /different history account/i);
      assert.match(result.staleError, /no longer matches/i);
      assert.match(result.storageError, /could not save listening history/i);
    } finally {
      await page.close();
    }
  });

  await t.test('an update cannot proceed if playback resumes while writes are pending', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const error = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const start = Date.now() - 3000;
        const history = new ErAudioHistory.ListeningHistory('update-race');
        await history.init();
        history.update({ videoId, position: 0, playing: true, now: start });
        history.update({ videoId, position: 2, playing: true, now: start + 2000 });
        history.close(start + 2000);
        let release;
        history.enqueue(() => new Promise((resolve) => { release = resolve; }));
        await Promise.resolve();
        const checkpoint = history.prepareUpdateCheckpoint().then(() => null, (failure) => failure.message);
        history.update({ videoId, position: 2, playing: true, now: start + 3000 });
        release();
        const message = await checkpoint;
        history.db.close();
        return message;
      });
      assert.match(error, /playback resumed/i);
    } finally {
      await page.close();
    }
  });

  await t.test('an update cannot proceed if playback resumes and pauses while writes are pending', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const error = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const start = Date.now() - 3000;
        const history = new ErAudioHistory.ListeningHistory('update-pause-race');
        await history.init();
        history.update({ videoId, position: 0, playing: true, now: start });
        history.update({ videoId, position: 2, playing: true, now: start + 2000 });
        history.close(start + 2000);
        let release;
        history.enqueue(() => new Promise((resolve) => { release = resolve; }));
        await Promise.resolve();
        const checkpoint = history.prepareUpdateCheckpoint().then(() => null, (failure) => failure.message);
        history.update({ videoId, position: 2, playing: true, now: start + 3000 });
        history.close(start + 3000);
        release();
        const message = await checkpoint;
        history.db.close();
        return message;
      });
      assert.match(error, /playback resumed/i);
    } finally {
      await page.close();
    }
  });

  await t.test('a checkpoint cannot replace a playback session that starts and ends during restoration', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const error = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const start = Date.now() - 3000;
        const before = new ErAudioHistory.ListeningHistory('update-restore-race');
        await before.init();
        before.update({ videoId, position: 0, playing: true, now: start });
        before.update({ videoId, position: 2, playing: true, now: start + 2000 });
        before.close(start + 2000);
        const checkpoint = await before.prepareUpdateCheckpoint();
        before.db.close();

        const after = new ErAudioHistory.ListeningHistory('update-restore-race');
        await after.init();
        let release;
        after.enqueue(() => new Promise((resolve) => { release = resolve; }));
        await Promise.resolve();
        const restoring = after.restoreUpdateCheckpoint(checkpoint).then(() => null, (failure) => failure.message);
        after.update({ videoId, position: 10, playing: true, now: start + 3000 });
        after.endSession();
        release();
        const message = await restoring;
        after.db.close();
        return message;
      });
      assert.match(error, /history changed while restoring/i);
    } finally {
      await page.close();
    }
  });

  for (const [source, initialSeconds] of [['wav', 8], ['mp3', 3]]) {
    await t.test(`a ${source} checkpoint restores its listening session after a restart`, async () => {
      const page = await browser.newPage();
      try {
        await page.goto(origin);
        const result = await page.evaluate(async ({ source, initialSeconds }) => {
          const videoId = `file_${'A'.repeat(43)}`;
          const now = Date.now() - 15000;
          const meta = () => ({ videoId, source, title: `test.${source}`, duration: 30 });
          const dbName = `update-local-file-${source}`;
          const history = new ErAudioHistory.ListeningHistory(dbName);
          await history.init();
          history.update({ videoId, position: 0, playing: true, now, getMeta: meta });
          history.update({ videoId, position: initialSeconds, playing: true,
            now: now + initialSeconds * 1000, getMeta: meta });
          history.close(now + initialSeconds * 1000);
          const playback = { videoId, title: `test.${source}`, duration: '00:30', local: false, source,
            state: 'paused', position: initialSeconds, speed: 1 };
          await history.saveUpdateCheckpoint('0.42.1', playback);
          history.closeDatabase();
          const restored = new ErAudioHistory.ListeningHistory(dbName);
          await restored.init();
          const saved = await restored.loadUpdateCheckpoint('0.42.1');
          const otherAccount = new ErAudioHistory.ListeningHistory(`${dbName}-other-account`);
          await otherAccount.init();
          const accountError = await otherAccount.restoreUpdateCheckpoint(saved.checkpoint)
            .then(() => null, (error) => error.message);
          otherAccount.closeDatabase();
          let staleError = null;
          if (saved.checkpoint.session.counted) {
            const stale = structuredClone(saved.checkpoint);
            stale.session.videoId = `file_${'B'.repeat(43)}`;
            stale.last.videoId = stale.session.videoId;
            staleError = await restored.restoreUpdateCheckpoint(stale)
              .then(() => null, (error) => error.message);
          }
          await restored.restoreUpdateCheckpoint(saved.checkpoint);
          restored.update({ videoId, position: initialSeconds, playing: true,
            now: now + (initialSeconds + 1) * 1000, getMeta: meta });
          restored.update({ videoId, position: initialSeconds + 6, playing: true,
            now: now + (initialSeconds + 7) * 1000, getMeta: meta });
          restored.close(now + (initialSeconds + 7) * 1000);
          const data = await restored.getAll();
          restored.closeDatabase();
          return { saved, data, accountError, staleError };
        }, { source, initialSeconds });
        assert.equal(result.saved.playback.source, source);
        assert.equal(result.saved.checkpoint.session.counted, source === 'wav');
        assert.match(result.accountError, /different history account/i);
        if (source === 'wav') assert.match(result.staleError, /no longer matches/i);
        assert.equal(result.data.videos[0].plays, 1);
        assert.deepEqual(result.data.spans.map(({ start, end }) => [start, end]), [[0, initialSeconds + 6]]);
      } finally {
        await page.close();
      }
    });
  }

  await t.test('a version-bound checkpoint survives a restart and is removed with history', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const before = await page.evaluate(async () => {
        const videoId = 'abcdefghijk';
        const start = Date.now() - 9000;
        const history = new ErAudioHistory.ListeningHistory('update-persisted');
        await history.init();
        history.update({ videoId, position: 0, playing: true, now: start });
        history.update({ videoId, position: 8, playing: true, now: start + 8000 });
        history.close(start + 8000);
        const playback = { videoId, title: 'Update test', duration: '10:00', local: true,
          state: 'paused', position: 8, speed: 1.234567, unrelated: 'not persisted' };
        const id = await history.saveUpdateCheckpoint('0.42.1', playback);
        history.db.close();
        return { id, start };
      });
      await page.reload();
      const after = await page.evaluate(async ({ id, start }) => {
        const videoId = 'abcdefghijk';
        const history = new ErAudioHistory.ListeningHistory('update-persisted');
        await history.init();
        const wrongVersion = await history.loadUpdateCheckpoint('0.42.2');
        const saved = await history.loadUpdateCheckpoint('0.42.1');
        await history.discardUpdateCheckpoint(crypto.randomUUID());
        const stillSaved = await history.loadUpdateCheckpoint('0.42.1');
        await history.restoreUpdateCheckpoint(saved.checkpoint);
        history.update({ videoId, position: saved.playback.position, rate: saved.playback.speed,
          playing: true, now: start + 9000 });
        history.update({ videoId, position: saved.playback.position + (5 * saved.playback.speed),
          rate: saved.playback.speed, playing: true, now: start + 14000 });
        history.close(start + 14000);
        const data = await history.getAll();
        await history.clear();
        const cleared = await history.loadUpdateCheckpoint('0.42.1');
        history.db.close();
        return { wrongVersion, savedId: saved.id, playback: saved.playback, retainedId: stillSaved.id, data, cleared, id };
      }, before);
      assert.equal(after.wrongVersion, null);
      assert.equal(after.savedId, before.id);
      assert.equal(after.retainedId, before.id);
      assert.deepEqual(after.playback, { videoId: 'abcdefghijk', title: 'Update test', duration: '10:00',
        local: true, state: 'paused', position: 8, speed: 1.234567 });
      assert.equal(after.data.videos[0].plays, 1);
      assert.deepEqual(after.data.spans.map(({ start, end }) => [start, end]), [[0, 14.2]]);
      assert.equal(after.cleared, null);
    } finally {
      await page.close();
    }
  });

  await t.test('saving a checkpoint fails if playback changes before the storage write', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-persist-race');
        await history.init();
        const enqueue = history.enqueue.bind(history);
        let release;
        let entered;
        const waiting = new Promise((resolve) => { entered = resolve; });
        history.enqueue = (operation) => enqueue(async () => {
          await new Promise((resolve) => { release = resolve; entered(); });
          return operation();
        });
        const saving = history.saveUpdateCheckpoint('0.42.1', null).then(() => null, (error) => error.message);
        await waiting;
        history.update({ videoId: 'abcdefghijk', position: 0, playing: true });
        history.close();
        release();
        const error = await saving;
        history.enqueue = enqueue;
        const saved = await history.loadUpdateCheckpoint('0.42.1');
        history.db.close();
        return { error, saved };
      });
      assert.match(result.error, /history changed while saving/i);
      assert.equal(result.saved, null);
    } finally {
      await page.close();
    }
  });

  await t.test('saving rejects playback changes between preparation and persistence', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-persist-gap');
        await history.init();
        const prepare = history.prepareUpdateCheckpoint.bind(history);
        history.prepareUpdateCheckpoint = async () => {
          const checkpoint = await prepare();
          history.update({ videoId: 'abcdefghijk', position: 0, playing: true });
          history.close();
          return checkpoint;
        };
        const error = await history.saveUpdateCheckpoint('0.42.1', null).then(() => null, (failure) => failure.message);
        const saved = await history.loadUpdateCheckpoint('0.42.1');
        history.db.close();
        return { error, saved };
      });
      assert.match(result.error, /history changed while saving/i);
      assert.equal(result.saved, null);
    } finally {
      await page.close();
    }
  });

  await t.test('clearing history while restoration is pending prevents a stale session returning', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const start = Date.now() - 9000;
        const before = new ErAudioHistory.ListeningHistory('update-clear-race');
        await before.init();
        before.update({ videoId: 'abcdefghijk', position: 0, playing: true, now: start });
        before.update({ videoId: 'abcdefghijk', position: 8, playing: true, now: start + 8000 });
        before.close(start + 8000);
        const checkpoint = await before.prepareUpdateCheckpoint();
        before.db.close();
        const history = new ErAudioHistory.ListeningHistory('update-clear-race');
        await history.init();
        let release;
        history.enqueue(() => new Promise((resolve) => { release = resolve; }));
        await Promise.resolve();
        const restoring = history.restoreUpdateCheckpoint(checkpoint).then(() => null, (error) => error.message);
        const clearing = history.clear();
        release();
        const error = await restoring;
        await clearing;
        const data = await history.getAll();
        const active = Boolean(history.session || history.last || history.current);
        history.db.close();
        return { error, data, active };
      });
      assert.match(result.error, /history changed while restoring/i);
      assert.deepEqual(result.data, { videos: [], spans: [] });
      assert.equal(result.active, false);
    } finally {
      await page.close();
    }
  });

  await t.test('a stale cleanup cannot remove a newer saved checkpoint', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-persist-cleanup');
        await history.init();
        const device = await history.getDeviceId();
        const first = await history.saveUpdateCheckpoint('0.42.1', null);
        const second = await history.saveUpdateCheckpoint('0.43.1', null);
        await history.discardUpdateCheckpoint(first);
        const retained = await history.loadUpdateCheckpoint('0.43.1');
        await history.discardUpdateCheckpoint(second);
        const discarded = await history.loadUpdateCheckpoint('0.43.1');
        await history.clear();
        const sameDevice = await history.getDeviceId();
        history.db.close();
        return { second, retained, discarded, device, sameDevice };
      });
      assert.equal(result.retained.id, result.second);
      assert.equal(result.discarded, null);
      assert.equal(result.sameDevice, result.device);
    } finally {
      await page.close();
    }
  });

  await t.test('playback resuming during a checkpoint write removes the incomplete checkpoint', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-persist-write-race');
        await history.init();
        const transaction = history.db.transaction.bind(history.db);
        let armed = true;
        history.db.transaction = (...args) => {
          const tx = transaction(...args);
          if (armed && args[0] === 'settings' && args[1] === 'readwrite') {
            armed = false;
            queueMicrotask(() => {
              history.update({ videoId: 'abcdefghijk', position: 0, playing: true });
              history.close();
            });
          }
          return tx;
        };
        const error = await history.saveUpdateCheckpoint('0.42.1', null).then(() => null, (failure) => failure.message);
        const saved = await history.loadUpdateCheckpoint('0.42.1');
        history.db.close();
        return { error, saved };
      });
      assert.match(result.error, /history changed while saving/i);
      assert.equal(result.saved, null);
    } finally {
      await page.close();
    }
  });

  await t.test('checkpoint versions reject malformed update identifiers', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-persist-version');
        await history.init();
        const errors = [];
        for (const version of ['01.2.3', '1.2.3-', '1.2.3-alpha..1', '1.2.3-01']) {
          errors.push(await history.saveUpdateCheckpoint(version, null).then(() => null, (failure) => failure.message));
        }
        const id = await history.saveUpdateCheckpoint('1.2.3-beta.1+build.7', null);
        const saved = await history.loadUpdateCheckpoint('1.2.3-beta.1+build.7');
        history.db.close();
        return { errors, id, saved };
      });
      assert.ok(result.errors.every((error) => /version is invalid/i.test(error)));
      assert.equal(result.saved.id, result.id);
    } finally {
      await page.close();
    }
  });

  await t.test('invalid or mismatched playback cannot be saved for an update', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const history = new ErAudioHistory.ListeningHistory('update-persist-playback');
        await history.init();
        const videoId = 'abcdefghijk';
        const now = Date.now() - 9000;
        history.update({ videoId, position: 0, playing: true, now });
        history.update({ videoId, position: 8, playing: true, now: now + 8000 });
        history.close(now + 8000);
        const playback = { videoId, title: 'Update test', duration: '10:00', local: true,
          state: 'paused', position: 8, speed: 1.25 };
        const invalid = [
          undefined, { ...playback, state: 'playing' }, { ...playback, position: NaN },
          { ...playback, position: -1 }, { ...playback, speed: 0 },
          { ...playback, source: 'mp3' },
          { ...playback, videoId: `file_${'A'.repeat(43)}` },
          { ...playback, videoId: `file_${'A'.repeat(43)}`, source: 'flac' },
          { ...playback, videoId: `file_${'A'.repeat(43)}`, source: 'wav' },
          { ...playback, videoId: `file_${'A'.repeat(43)}`, source: 'wav', local: false, title: 'C:\\private\\test.wav' },
        ];
        const errors = [];
        for (const value of invalid) {
          errors.push(await history.saveUpdateCheckpoint('0.42.1', value).then(() => null, (error) => error.message));
        }
        const mismatch = await history.saveUpdateCheckpoint('0.42.1', { ...playback, videoId: 'lmnopqrstuv' })
          .then(() => null, (error) => error.message);
        const saved = await history.loadUpdateCheckpoint('0.42.1');
        history.db.close();
        return { errors, mismatch, saved };
      });
      assert.ok(result.errors.every((error) => /playback checkpoint is invalid/i.test(error)));
      assert.match(result.mismatch, /playback and listening history do not match/i);
      assert.equal(result.saved, null);
    } finally {
      await page.close();
    }
  });
});
