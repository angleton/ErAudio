const desktopUpdateKey = 'eraudio:desktop-update';
const desktopUpdateAccountWarning = 'Sign in to the same history account used before the update to restore your paused playback.';
let desktopUpdateStartup = null;
let desktopUpdateDirty = false;
let desktopUpdateRestoring = false;
let desktopUpdateRestoreAgain = false;
let desktopUpdateCue = null;
let desktopUpdateInitialPlaybackGeneration = 0;
let desktopRecoveredCheckpoint = null;
let desktopRecoverySaving = false;
let updateLocalResume = null;

function desktopUpdateWarning(message, error) {
  if (error) console.error(message, error);
  playbackWarning.textContent = message;
  playbackWarning.hidden = false;
  announceEvent({ type: 'error', name: message });
}

async function discardRecoveredDesktopUpdate() {
  const recovered = desktopRecoveredCheckpoint;
  const store = listeningHistory;
  if (!recovered || recovered.store.dbName !== store.dbName) return;
  localStorage.removeItem(desktopUpdateKey);
  desktopRecoveredCheckpoint = null;
  await store.discardUpdateCheckpoint(recovered.id);
}

function settleRecoveredListening() {
  const recovered = desktopRecoveredCheckpoint;
  const store = listeningHistory;
  const span = store.current;
  if (!recovered || desktopRecoverySaving || recovered.store.dbName !== store.dbName || !span
    || (!span.session.counted && span.end - span.start < ErAudioHistory.MIN_SPAN_SECONDS)) return;
  desktopRecoverySaving = true;
  void (async () => {
    if (!span.session.counted) {
      store.flushCurrent();
      await store.queue;
      if (!store.available || !span.session.counted || span.id === undefined) {
        throw new Error('The resumed listening span could not be saved.');
      }
    }
    if (desktopRecoveredCheckpoint === recovered && listeningHistory === store) {
      await discardRecoveredDesktopUpdate();
    }
  })().catch((error) => {
    desktopUpdateWarning('Could not finish saving the restored listening session.', error);
  }).finally(() => { desktopRecoverySaving = false; });
}

function readDesktopUpdate() {
  const raw = localStorage.getItem(desktopUpdateKey);
  if (raw === null) return null;
  const saved = JSON.parse(raw);
  if (!saved || typeof saved.target !== 'string' || typeof saved.origin !== 'string'
    || typeof saved.dbName !== 'string' || !saved.dbName.startsWith('eraudio-history')
    || typeof saved.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(saved.id)) {
    throw new Error('The saved update recovery information is invalid.');
  }
  return saved;
}

async function restoreDesktopUpdate() {
  if (!desktopUpdateStartup) return;
  if (desktopUpdateRestoring) {
    desktopUpdateRestoreAgain = true;
    return;
  }
  desktopUpdateRestoring = true;
  try {
    const { saved, version } = await desktopUpdateStartup;
    if (!saved) return;
    if (version !== saved.target && version !== saved.origin) {
      throw new Error('This update recovery belongs to a different desktop version.');
    }
    const store = listeningHistory;
    if (store.dbName !== saved.dbName) {
      desktopUpdateWarning(desktopUpdateAccountWarning);
      return;
    }
    if (desktopUpdateDirty || localHistory.playbackGeneration !== desktopUpdateInitialPlaybackGeneration
      || store.current || store.session) {
      throw new Error('Playback changed before the update could be restored. Restart ErAudio to retry.');
    }
    const checkpoint = await store.loadUpdateCheckpoint(saved.target);
    if (!checkpoint || checkpoint.id !== saved.id) throw new Error('The saved update checkpoint was not found.');
    if (store !== listeningHistory || desktopUpdateDirty) {
      throw new Error('Playback or account changed while restoring the update.');
    }
    await store.restoreUpdateCheckpoint(checkpoint.checkpoint);
    if (store !== listeningHistory || desktopUpdateDirty) {
      throw new Error('Playback or account changed while restoring the update.');
    }
    const playback = checkpoint.playback;
    if (playback) {
      updateControl('speed', playback.speed);
      if (playback.source) {
        desktopUpdateCue = null;
        let track = localQueue.tracks.find((entry) => entry.videoId === playback.videoId);
        if (!track) {
          track = { videoId: playback.videoId, title: playback.title, source: playback.source };
          localQueue.tracks.push(track);
          persistLocalQueue();
        }
        playingList = localQueue;
        playingTrack = track;
        track.duration = playback.duration;
        track.markers ||= { chapters: [], timestamps: [], duration: 0 };
        updateLocalResume = { videoId: track.videoId, position: playback.position };
        localAudioStatus.textContent = `Select ${track.title} again to continue from the saved position.`;
        renderLocalQueue();
      } else {
        const track = playback.local && favoriteLists[0].tracks.find((entry) => entry.videoId === playback.videoId);
        playingList = track ? favoriteLists[0] : null;
        playingTrack = track || { videoId: playback.videoId, title: playback.title, duration: playback.duration };
        pendingPlayerPlayback = false;
        desktopUpdateCue = { videoId: playback.videoId, position: playback.position };
        if (ytReady) {
          ytPlayer.cueVideoById({ videoId: playback.videoId, startSeconds: playback.position });
          desktopUpdateCue = null;
        }
      }
      ensureMarkers(playingTrack);
      resetTransportDisplay();
      updateTimeDisplay(playback.position, 0);
      updateNowPlaying();
    }
    desktopRecoveredCheckpoint = { store, id: saved.id, videoId: playback?.videoId };
    desktopUpdateStartup = null;
    if (playbackWarning.textContent === desktopUpdateAccountWarning) {
      playbackWarning.hidden = true;
      playbackWarning.textContent = '';
    }
    clearEventError(desktopUpdateAccountWarning);
    if (playback?.source) desktopUpdateWarning(`Playback was restored paused. Select ${playback.title} again before playing.`);
    else if (version === saved.origin) desktopUpdateWarning('The update was not installed. Playback was restored paused.');
  } catch (error) {
    desktopUpdateWarning(`Could not restore the desktop update: ${error.message || error}`, error);
  } finally {
    desktopUpdateRestoring = false;
    if (desktopUpdateRestoreAgain) {
      desktopUpdateRestoreAgain = false;
      queueMicrotask(() => { void restoreDesktopUpdate(); });
    }
  }
}

async function prepareDesktopUpdate(version) {
  if (!window.confirm(`Install desktop update ${version}? Playback will pause and ErAudio will restart. `
    + 'You may need to sign in again or reselect a local audio file to restore playback.')) return;
  if (readDesktopUpdate() && (!desktopRecoveredCheckpoint
    || desktopRecoveredCheckpoint.store.dbName !== listeningHistory.dbName)) {
    throw new Error('A previous update is still waiting to be restored.');
  }
  if (historySyncBusy || document.querySelector('dialog:modal')) throw new Error('Finish the current operation before updating.');
  const dialog = document.createElement('dialog');
  dialog.className = 'open-dialog';
  dialog.setAttribute('aria-label', 'Preparing desktop update');
  dialog.innerHTML = '<div class="open-dialog-body">Pausing playback and saving listening history before the update…</div>';
  dialog.addEventListener('cancel', (event) => event.preventDefault());
  document.body.append(dialog);
  showPlayerSafeDialog(dialog);
  let savedId = null;
  let markerWritten = false;
  let recoveryBlocked = false;
  const store = listeningHistory;
  const track = playingTrack;
  try {
    await discardRecoveredDesktopUpdate();
    cancelNudgePreview(true);
    stopSpeedRamp();
    pendingPlayerPlayback = false;
    if (isLocalAudio()) {
      localAudio.pause();
    } else if (ytReady && track) {
      const state = ytPlayer.getPlayerState();
      if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) ytPlayer.pauseVideo();
      const deadline = performance.now() + 5000;
      while (ytPlayer.getPlayerState() === YT.PlayerState.PLAYING
        || ytPlayer.getPlayerState() === YT.PlayerState.BUFFERING) {
        if (performance.now() >= deadline) throw new Error('YouTube did not confirm that playback paused.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    if (track !== playingTrack || store !== listeningHistory) throw new Error('Playback or account changed while pausing.');
    recordListening();
    let playback = null;
    if (track && (isLocalAudio(track) || (ytReady && ytPlayer.getVideoData?.()?.video_id === track.videoId))) {
      const state = isLocalAudio(track) ? (localAudio.paused ? 'paused' : null)
        : ({ [YT.PlayerState.PAUSED]: 'paused', [YT.PlayerState.CUED]: 'cued' })[ytPlayer.getPlayerState()];
      if (!state) throw new Error('Playback is not paused or cued.');
      playback = {
        videoId: track.videoId, title: String(track.title || ''), duration: String(track.duration || '--:--'),
        local: playingList === favoriteLists[0], state,
        position: isLocalAudio(track) ? (updateLocalResume?.position ?? localAudio.currentTime) : ytPlayer.getCurrentTime(),
        speed: currentSpeedRate(),
        ...(isLocalAudio(track) ? { source: track.source } : {}),
      };
    }
    const origin = await window.ErAudioDesktop.appVersion();
    const historyGeneration = store.checkpointGeneration;
    const playbackGeneration = store.playbackGeneration;
    savedId = await store.saveUpdateCheckpoint(version, playback);
    if (track !== playingTrack || store !== listeningHistory || store.current
      || store.checkpointGeneration !== historyGeneration || store.playbackGeneration !== playbackGeneration
      || (playback && currentSpeedRate() !== playback.speed)
      || (isLocalAudio(track) && !localAudio.paused)
      || (playback && isLocalAudio(track) && !updateLocalResume
        && Math.abs(localAudio.currentTime - playback.position) > 0.1)
      || (!isLocalAudio(track) && ytReady && track && [YT.PlayerState.PLAYING, YT.PlayerState.BUFFERING].includes(ytPlayer.getPlayerState()))
      || (playback && !isLocalAudio(track) && (ytPlayer.getVideoData?.()?.video_id !== track.videoId
        || Math.abs(ytPlayer.getCurrentTime() - playback.position) > 0.1))) {
      throw new Error('Playback or account changed while saving the update.');
    }
    const marker = JSON.stringify({ target: version, origin, dbName: store.dbName, id: savedId });
    localStorage.setItem(desktopUpdateKey, marker);
    markerWritten = true;
    if (localStorage.getItem(desktopUpdateKey) !== marker) throw new Error('Could not save update recovery information.');
    await window.ErAudioDesktop.installUpdate(version);
    throw new Error('The installer did not close ErAudio.');
  } catch (error) {
    const cleanupErrors = [];
    let markerRemovalFailed = false;
    let checkpointRemovalFailed = false;
    if (markerWritten) {
      try { localStorage.removeItem(desktopUpdateKey); } catch (cleanupError) {
        markerRemovalFailed = true;
        cleanupErrors.push(`recovery marker: ${cleanupError.message || cleanupError}`);
      }
    }
    if (savedId) {
      try { await store.discardUpdateCheckpoint(savedId); } catch (cleanupError) {
        checkpointRemovalFailed = true;
        cleanupErrors.push(`history checkpoint: ${cleanupError.message || cleanupError}`);
      }
    }
    if (cleanupErrors.length) {
      recoveryBlocked = markerRemovalFailed && checkpointRemovalFailed;
      if (recoveryBlocked) {
        dialog.textContent = 'The update failed and its recovery data could not be cleared. Close and reopen ErAudio before continuing playback.';
      }
      throw new Error(`${error.message || error}. Could not clear ${cleanupErrors.join('; ')}.`);
    }
    throw error;
  } finally {
    if (!recoveryBlocked) {
      dialog.close();
      dialog.remove();
      restoreVideoAfterDialog();
    }
  }
}

function initializeDesktopUpdates() {
  if (!window.ErAudioDesktop?.installUpdate || !window.ErAudioDesktop?.appVersion || !window.ErAudioDesktop?.setUpdateHandler) return;
  window.ErAudioDesktop.setUpdateHandler(prepareDesktopUpdate);
  try {
    const saved = readDesktopUpdate();
    if (saved) {
      desktopUpdateInitialPlaybackGeneration = localHistory.playbackGeneration;
      desktopUpdateStartup = Promise.all([window.ErAudioDesktop.appVersion(), localHistoryReady])
        .then(([version, ready]) => {
          if (!ready) throw new Error('Listening history storage is unavailable.');
          return { saved, version };
        });
      const markPlaybackChanged = (event) => {
        if (event.type === 'keydown' && ['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
        if (!(event.target instanceof Element)
          || !event.target.closest('#account-controls, #login-notice, #history-sync, #history-pair-actions, #shared-pair-dialog, #btn-hist')) {
          desktopUpdateDirty = true;
          const localTrack = event.target instanceof Element && event.target.closest('[data-local-audio-id]');
          if (event.type === 'keydown' || (event.target instanceof Element
            && event.target.closest('.transport-btn:not([data-action="play"]):not([data-action="pause"]), #scrubber, #playlist-list, #local-audio-list, #open-dialog')
            && (!localTrack || localTrack.dataset.localAudioId !== desktopRecoveredCheckpoint?.videoId))) {
            void discardRecoveredDesktopUpdate().catch((error) => {
              desktopUpdateWarning('Could not clear the completed update checkpoint.', error);
            });
          }
        }
      };
      for (const type of ['pointerdown', 'keydown', 'input']) document.addEventListener(type, markPlaybackChanged, true);
      void restoreDesktopUpdate();
    }
  } catch (error) {
    desktopUpdateWarning(`Could not read desktop update recovery: ${error.message || error}`, error);
  }
}
