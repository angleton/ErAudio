(() => {
  const choose = document.querySelector('#skin-choose');
  const reset = document.querySelector('#skin-reset');
  const input = document.querySelector('#skin-file');
  const status = document.querySelector('#skin-status');
  const root = document.documentElement;
  const menu = document.querySelector('#skin-menu');
  const menuToggle = document.querySelector('#skin-menu-toggle');
  const paneToggles = document.querySelectorAll('.skin-pane-toggle');
  const resize = document.querySelector('#player-resize');
  const pause = document.querySelector('.transport-btn.pause');
  const mainWindow = document.querySelector('.main-window');
  const loginNotice = document.querySelector('#login-notice');
  const loginPlaceholder = document.createComment('skin mode: desktop login notice');
  const warningPlaceholder = document.createComment('skin mode: desktop log warning');
  const menuItems = [
    '.toggle-buttons', '.memory-actions', '#skin-status', '#memory-message', '#locations-panel',
    '.main-window > .title-bar', '#live-level-setup', '#visualizer-minimize', '#visualizer-fullscreen',
  ].map((selector) => {
    const element = document.querySelector(selector);
    const placeholder = document.createComment(`skin menu: ${selector}`);
    return { element, placeholder };
  });
  const filesWanted = new Set(['main.bmp', 'titlebar.bmp', 'cbuttons.bmp', 'pledit.bmp', 'pledit.txt']);
  const maxArchive = 16 * 1024 * 1024;
  const maxExpanded = 8 * 1024 * 1024;
  const properties = ['--skin-main', '--skin-title', '--skin-control', '--skin-normal', '--skin-current',
    '--skin-background', '--skin-selected', '--skin-playlist-font', '--skin-playlist-button-bg',
    '--skin-playlist-button-fg', ...['top-left', 'top-right', 'top-title', 'top-tile', 'left', 'right',
      'bottom', 'bottom-edge', 'close', 'add', 'add-pressed', 'remove', 'remove-pressed',
      'select', 'select-pressed'].map((name) => `--skin-playlist-${name}`),
    ...['previous', 'play', 'pause', 'stop', 'next', 'open']
      .flatMap((name) => [`--skin-${name}`, `--skin-${name}-pressed`])];

  function report(message, error) {
    status.textContent = message;
    if (error) console.error(message, error);
  }

  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('eraudio-skins', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('skins');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Skin storage is blocked.'));
    });
  }

  async function storedSkin(mode, action) {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('skins', mode);
        const request = action(tx.objectStore('skins'));
        let value;
        request.onsuccess = () => { value = request.result; };
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Skin storage was interrupted.'));
      });
    } finally {
      db.close();
    }
  }

  function unzip(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b
      || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
      throw new Error('Choose a valid .wsz or .zip skin archive.');
    }
    const view = new DataView(buffer);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
        end = i;
        break;
      }
    }
    if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)
      || view.getUint16(end + 8, true) !== view.getUint16(end + 10, true)
      || view.getUint16(end + 10, true) > 256
      || view.getUint32(end + 16, true) + view.getUint32(end + 12, true) > end) {
      throw new Error('The skin archive is incomplete or unsupported.');
    }
    const found = new Map();
    let count = 0;
    let expanded = 0;
    const unzipper = new fflate.Unzip((file) => {
      if (++count > 256) throw new Error('The skin contains too many files.');
      const name = file.name.replaceAll('\\', '/').split('/').pop().toLowerCase();
      if (!filesWanted.has(name)) return;
      if (found.has(name)) throw new Error(`The skin contains duplicate ${name} files.`);
      if (file.originalSize > maxExpanded) throw new Error('The skin artwork is too large.');
      const entry = { chunks: [], length: 0, complete: false };
      found.set(name, entry);
      file.ondata = (error, chunk, final) => {
        if (error) throw error;
        entry.length += chunk.length;
        expanded += chunk.length;
        if (entry.length > maxExpanded || expanded > maxExpanded) {
          throw new Error('The expanded skin is too large.');
        }
        entry.chunks.push(chunk);
        entry.complete = final;
      };
      file.start();
    });
    unzipper.register(fflate.UnzipInflate);
    for (let offset = 0; offset < bytes.length; offset += 4096) {
      unzipper.push(bytes.subarray(offset, Math.min(offset + 4096, bytes.length)), offset + 4096 >= bytes.length);
    }
    if (!found.size || [...found.values()].some((entry) => !entry.complete)) {
      throw new Error('No supported complete skin artwork was found.');
    }
    return new Map([...found].map(([name, entry]) => {
      const data = new Uint8Array(entry.length);
      let offset = 0;
      for (const chunk of entry.chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
      }
      return [name, data];
    }));
  }

  async function bitmap(bytes, minWidth, minHeight) {
    if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
      throw new Error('A skin bitmap is invalid.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getInt32(18, true);
    const height = Math.abs(view.getInt32(22, true));
    if (width < minWidth || height < minHeight || width > 4096 || height > 4096
      || width * height > 2_000_000) {
      throw new Error('A skin bitmap has invalid dimensions.');
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/bmp' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function crop(image, x, y, width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(image, x, y, width, height, 0, 0, width, height);
    return `url("${canvas.toDataURL('image/png')}")`;
  }

  async function prepare(file) {
    if (!(file instanceof Blob) || file.size > maxArchive) {
      throw new Error('Skin files must be no larger than 16 MiB.');
    }
    const entries = unzip(await file.arrayBuffer());
    const theme = {};
    if (entries.has('pledit.txt')) {
      const text = new TextDecoder('windows-1252').decode(entries.get('pledit.txt'));
      for (const line of text.split(/\r?\n/)) {
        const color = /^\s*(normal|current|normalbg|selectedbg|mbbg|mbfg)\s*=\s*(#[0-9a-f]{6})\s*$/i.exec(line);
        if (color) {
          const property = { normal: '--skin-normal', current: '--skin-current',
            normalbg: '--skin-background', selectedbg: '--skin-selected',
            mbbg: '--skin-playlist-button-bg', mbfg: '--skin-playlist-button-fg' }[color[1].toLowerCase()];
          theme[property] = color[2];
        }
        const font = /^\s*font\s*=\s*([\p{L}\p{N} _.-]{1,64})\s*$/iu.exec(line);
        if (font?.[1].trim()) theme['--skin-playlist-font'] = `"${font[1].trim()}", sans-serif`;
      }
    }
    if (entries.has('pledit.bmp')) {
      const image = await bitmap(entries.get('pledit.bmp'), 204, 110);
      for (const [name, x, y, width, height] of [
        ['top-left', 0, 0, 25, 20], ['top-title', 26, 0, 100, 20],
        ['top-tile', 127, 0, 25, 20], ['top-right', 166, 0, 12, 20],
        ['left', 0, 42, 12, 29], ['right', 31, 42, 20, 29],
        ['bottom', 179, 0, 25, 38], ['bottom-edge', 179, 32, 25, 6],
        ['close', 166, 3, 9, 9], ['add', 0, 111, 22, 18], ['add-pressed', 23, 111, 22, 18],
        ['remove', 54, 149, 22, 18], ['remove-pressed', 77, 149, 22, 18],
        ['select', 104, 149, 22, 18], ['select-pressed', 127, 149, 22, 18],
      ]) {
        if (x + width <= image.naturalWidth && y + height <= image.naturalHeight) {
          theme[`--skin-playlist-${name}`] = crop(image, x, y, width, height);
        }
      }
    }
    if (entries.has('titlebar.bmp')) {
      const image = await bitmap(entries.get('titlebar.bmp'), 101, 14);
      theme['--skin-title'] = crop(image, 100, 0, 1, 14);
    }
    if (entries.has('main.bmp')) {
      const image = await bitmap(entries.get('main.bmp'), 275, 116);
      theme['--skin-main'] = crop(image, 0, 0, 275, 116);
      theme['--skin-control'] = crop(image, 10, 87, 1, 26);
    }
    if (entries.has('cbuttons.bmp')) {
      const image = await bitmap(entries.get('cbuttons.bmp'), 136, 36);
      for (const [name, x, width] of [['previous', 0, 23], ['play', 23, 23], ['pause', 46, 23],
        ['stop', 69, 23], ['next', 92, 23], ['open', 115, 21]]) {
        theme[`--skin-${name}`] = crop(image, x, 0, width, 18);
        theme[`--skin-${name}-pressed`] = crop(image, x, 18, width, 18);
      }
    }
    if (!Object.keys(theme).length) throw new Error('No supported skin artwork was found.');
    return theme;
  }

  function clearTheme() {
    const wasActive = root.classList.contains('skin-active');
    menu.hidden = true;
    menuToggle.setAttribute('aria-expanded', 'false');
    menuToggle.hidden = true;
    paneToggles.forEach((toggle) => { toggle.hidden = true; });
    resize.disabled = false;
    pause.hidden = true;
    for (const { element, placeholder } of menuItems) {
      if (placeholder.isConnected && element.parentElement === menu) placeholder.replaceWith(element);
      else placeholder.remove();
    }
    if (loginPlaceholder.isConnected) loginPlaceholder.replaceWith(loginNotice);
    if (warningPlaceholder.isConnected) {
      const warning = document.querySelector('#desktop-log-warning');
      if (warning) warningPlaceholder.replaceWith(warning);
      else warningPlaceholder.remove();
    }
    root.classList.remove('skin-active', 'skin-has-buttons', 'skin-has-main', 'skin-has-playlist',
      'skin-has-playlist-font', 'skin-has-palette', 'skin-has-menu-palette');
    for (const property of properties) root.style.removeProperty(property);
    if (wasActive) document.dispatchEvent(new Event('eraudio:skin-removed'));
  }

  function apply(theme) {
    clearTheme();
    for (const [name, value] of Object.entries(theme)) root.style.setProperty(name, value);
    root.classList.add('skin-active');
    root.classList.toggle('skin-has-buttons', Boolean(theme['--skin-play']));
    root.classList.toggle('skin-has-main', Boolean(theme['--skin-main']));
    root.classList.toggle('skin-has-playlist', Boolean(theme['--skin-playlist-top-left']));
    root.classList.toggle('skin-has-playlist-font', Boolean(theme['--skin-playlist-font']));
    root.classList.toggle('skin-has-palette', Boolean(theme['--skin-normal'] && theme['--skin-background']));
    root.classList.toggle('skin-has-menu-palette', Boolean(theme['--skin-playlist-button-bg'] && theme['--skin-playlist-button-fg']));
    for (const { element, placeholder } of menuItems) {
      if (!mainWindow.contains(element)) continue;
      element.before(placeholder);
      menu.append(element);
    }
    if (loginNotice.parentElement === mainWindow) {
      loginNotice.before(loginPlaceholder);
      mainWindow.before(loginNotice);
    }
    const warning = document.querySelector('#desktop-log-warning');
    if (warning?.parentElement === mainWindow) {
      warning.before(warningPlaceholder);
      mainWindow.before(warning);
    }
    resize.disabled = true;
    pause.hidden = false;
    menuToggle.hidden = false;
    paneToggles.forEach((toggle) => {
      toggle.setAttribute('aria-pressed', String(!document.getElementById(toggle.getAttribute('aria-controls')).hidden));
      toggle.hidden = false;
    });
    reset.hidden = false;
  }

  function closeMenu() {
    menu.hidden = true;
    menuToggle.setAttribute('aria-expanded', 'false');
  }

  menuToggle.addEventListener('click', () => {
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    menu.hidden = false;
    const rect = menuToggle.getBoundingClientRect();
    const playerRect = mainWindow.getBoundingClientRect();
    const width = menu.getBoundingClientRect().width;
    const video = document.querySelector('#video-window');
    const videoRect = video.getBoundingClientRect();
    const candidates = [
      [playerRect.right + 4, rect.top],
      [playerRect.left - width - 4, rect.top],
      [Math.max(0, Math.min(rect.left, innerWidth - width)), rect.bottom],
    ];
    for (const [left, top] of candidates) {
      if (left < 0 || left + width > innerWidth || top < 0) continue;
      let height = innerHeight - top - 4;
      if (!video.hidden && left < videoRect.right && left + width > videoRect.left
        && top < videoRect.bottom) {
        height = Math.min(height, videoRect.top - top);
      }
      if (height < 64) continue;
      menu.style.maxHeight = `${Math.min(360, height)}px`;
      if (positionPopupAwayFromVideo(menu, left, top)) {
        menuToggle.setAttribute('aria-expanded', 'true');
        return;
      }
    }
    closeMenu();
    const warning = document.querySelector('#playback-warning');
    warning.textContent = 'Move or reduce the video, or enlarge the window, to open this menu.';
    warning.hidden = false;
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !menuToggle.contains(event.target)) closeMenu();
  });
  menu.addEventListener('click', (event) => {
    if (event.target.closest('.toggle-buttons button')) closeMenu();
  });
  window.addEventListener('resize', closeMenu);
  window.addEventListener('scroll', (event) => {
    if (!(event.target instanceof Node) || !menu.contains(event.target)) closeMenu();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (menu.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    closeMenu();
    menuToggle.focus();
    event.stopPropagation();
  });

  function busy(value) {
    choose.disabled = value;
    reset.disabled = value;
  }

  choose.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    busy(true);
    try {
      const theme = await prepare(file);
      await storedSkin('readwrite', (store) => store.put({ name: file.name, file }, 'active'));
      apply(theme);
      report(`Skin applied: ${file.name}. Saved only in this browser.`);
    } catch (error) {
      report(`Could not apply skin: ${error.message}`, error);
    } finally {
      busy(false);
    }
  });
  reset.addEventListener('click', async () => {
    busy(true);
    try {
      await storedSkin('readwrite', (store) => store.delete('active'));
      clearTheme();
      reset.hidden = true;
      report('Skin removed. ErAudio’s default appearance is restored.');
    } catch (error) {
      report('Could not remove the saved skin.', error);
    } finally {
      busy(false);
    }
  });

  busy(true);
  storedSkin('readonly', (store) => store.get('active')).then(async (saved) => {
    if (!saved) return;
    reset.hidden = false;
    const theme = await prepare(saved.file);
    apply(theme);
    report(`Skin restored: ${saved.name}. Saved only in this browser.`);
  }).catch((error) => {
    report('Could not restore the saved skin. Choose another skin or remove it.', error);
  }).finally(() => busy(false));
})();
