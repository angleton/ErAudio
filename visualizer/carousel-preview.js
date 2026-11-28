(() => {
  const availablePlayers = [
    { track: 'Night Drive', time: '02:18', bpm: 124, status: 'PLAYING', audible: false },
    { track: 'Neon Horizon', time: '01:42', bpm: 126, status: 'PLAYING', audible: false },
    { track: 'After Hours', time: '00:36', bpm: 122, status: 'PAUSED', audible: false },
    { track: 'Electric Current', time: '03:07', bpm: 128, status: 'PLAYING', audible: true },
    { track: 'Distant Signals', time: '04:11', bpm: 120, status: 'PLAYING', audible: false },
    { track: 'Last Light', time: '00:00', bpm: 125, status: 'CUED', audible: false },
    { track: 'Northern Lights', time: '01:14', bpm: 121, status: 'PLAYING', audible: false },
    { track: 'Low Orbit', time: '00:22', bpm: 127, status: 'PAUSED', audible: false },
    { track: 'Echo Chamber', time: '02:53', bpm: 123, status: 'PLAYING', audible: false },
    { track: 'Golden Hour', time: '00:00', bpm: 118, status: 'CUED', audible: false },
    { track: 'Midnight Transit', time: '03:26', bpm: 129, status: 'PLAYING', audible: false },
    { track: 'First Light', time: '00:45', bpm: 124, status: 'PAUSED', audible: false },
  ].map((player, index) => ({ ...player, number: index + 1 }));
  const players = availablePlayers.slice(0, 6).map((player) => ({ ...player, name: 'ErAudio' }));
  const stage = document.querySelector('#carousel-stage');
  const carousel = document.querySelector('.carousel');
  const mixer = document.querySelector('.mixer');
  const selector = document.querySelector('#selector');
  const selection = document.querySelector('#selection');
  const renameMessage = document.querySelector('#rename-message');
  const addPlayer = document.querySelector('#add-player');
  const removePlayer = document.querySelector('#remove-player');
  const previous = document.querySelector('#previous');
  const next = document.querySelector('#next');
  let selected = 0;
  let cards = [];
  let buttons = [];
  let wheelDistance = 0;
  let lastWheelAt = 0;

  function makeCard(player, index) {
    const card = document.createElement('div');
    card.className = 'player';
    const levels = [35, 62, 90, 54, 72, 39, 67, 45, 80, 57, 32, 63]
      .map((level, band) => `<span style="height:${20 + (level + index * 13 + band * index * 3) % 80}%"></span>`).join('');
    card.innerHTML = `
      <div class="player-title">
        <span class="player-name"><span>${player.number}</span><input type="text" aria-label="Name for player ${player.number}" title="Rename player ${player.number}"></span>
        <span class="player-status">${player.audible ? 'AUDIBLE IN MIX' : player.status}</span>
      </div>
      <button class="player-select" type="button">
        <div class="screen">
          <div class="track">${player.track}</div>
          <div class="screen-meta"><span>${player.time} &nbsp; ${player.status}</span><span>${player.bpm} BPM</span></div>
          <div class="spectrum" aria-hidden="true">${levels}</div>
        </div>
        <div class="seek"></div>
        <div class="player-controls" aria-hidden="true"><span>|&lt;</span><span>&#9654;</span><span>||</span><span>&gt;|</span><span class="volume"></span><span>DJ</span></div>
      </button>`;
    const name = card.querySelector('input');
    name.value = player.name;
    name.addEventListener('focus', () => {
      renameMessage.hidden = true;
      select(index);
    });
    name.addEventListener('blur', () => {
      const value = name.value.trim();
      if (!value) {
        name.value = player.name;
        renameMessage.textContent = `Player ${player.number} needs a name; the previous name was restored.`;
        renameMessage.hidden = false;
        return;
      }
      name.value = player.name = value;
      render();
    });
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') name.value = player.name;
        name.blur();
      }
    });
    card.querySelector('.player-title').addEventListener('click', (event) => {
      if (event.target !== name) select(index);
    });
    card.querySelector('.player-select').addEventListener('click', () => select(index));
    stage.append(card);
    return card;
  }

  function makeButton(player, index) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = String(player.number).padStart(2, '0');
    button.addEventListener('click', () => select(index));
    selector.append(button);
    return button;
  }

  function rebuildPlayers() {
    cards.forEach((card) => card.remove());
    selector.replaceChildren();
    cards = players.map(makeCard);
    buttons = players.map(makeButton);
    document.querySelector('#player-count').textContent = `${players.length} / ${availablePlayers.length} MOCK PLAYERS`;
    document.querySelector('#mixer-count').textContent = `${players.length} CHANNEL${players.length === 1 ? '' : 'S'} / ONE MIX`;
    document.querySelector('#mixer-channels').innerHTML = players.map((player) => `
      <span class="channel${player.audible ? ' audible' : ''}">
        <span>${String(player.number).padStart(2, '0')}</span><span class="meter"></span>
        <span class="fader" style="--position: ${player.audible ? '25%' : '75%'}"></span>
      </span>`).join('');
    const audible = players.find((player) => player.audible);
    document.querySelector('#mixer-output').textContent = audible
      ? `OUTPUT  ${String(audible.number).padStart(2, '0')} AUDIBLE` : 'OUTPUT  SILENT';
    addPlayer.disabled = players.length === availablePlayers.length;
    removePlayer.disabled = previous.disabled = next.disabled = players.length === 0;
    render();
  }

  function render() {
    if (!players.length) {
      selection.textContent = 'NO PLAYERS. ADD AN ERAUDIO TO BEGIN.';
      return;
    }
    const radiusX = Math.max(0, (stage.clientWidth - cards[0].offsetWidth) / 2 - 8)
      * (stage.clientWidth < 600 ? 1 : 0.85);
    const radiusY = stage.clientHeight * 0.27;
    cards.forEach((card, index) => {
      const angle = (index - selected) * 2 * Math.PI / players.length;
      const depth = (Math.cos(angle) + 1) / 2;
      const x = Math.sin(angle) * radiusX;
      const y = Math.cos(angle) * radiusY;
      const scale = 0.48 + depth * 0.52;
      const turn = -Math.sin(angle) * 18;
      card.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) perspective(800px) rotateY(${turn}deg) scale(${scale})`;
      card.style.zIndex = String(Math.round(depth * 100) + (depth > 0.5 ? 100 : 1));
      card.style.opacity = String(0.65 + depth * 0.35);
      card.classList.toggle('selected', index === selected);
      const player = players[index];
      card.querySelector('.player-select').setAttribute('aria-pressed', String(index === selected));
      card.querySelector('.player-select').setAttribute('aria-label', `Select ${player.number} ${player.name}, ${player.track}, ${player.status.toLowerCase()}${player.audible ? ', audible in mix' : ''}`);
      buttons[index].setAttribute('aria-pressed', String(index === selected));
      buttons[index].setAttribute('aria-label', `Select ${player.number} ${player.name}: ${player.track}${player.audible ? ', audible in mix' : ''}`);
    });
    const player = players[selected];
    const heading = document.createElement('strong');
    heading.textContent = `SELECTED: ${player.number} ${player.name} / ${player.track}`;
    selection.replaceChildren(heading, document.createElement('br'), document.createTextNode(
      `${player.status} \u00b7 ${player.bpm} BPM${player.audible ? ' \u00b7 AUDIBLE IN MIX' : ' \u00b7 NOT AUDIBLE IN MIX'}`,
    ));
  }

  function select(index) {
    if (!players.length) return;
    if (index !== selected && document.activeElement instanceof HTMLInputElement
      && cards[selected]?.contains(document.activeElement)) document.activeElement.blur();
    setMixerFocused(false);
    selected = (index + players.length) % players.length;
    render();
  }

  function setMixerFocused(focused) {
    mixer.classList.toggle('focused', focused);
    mixer.setAttribute('aria-pressed', String(focused));
  }

  mixer.addEventListener('click', () => setMixerFocused(!mixer.classList.contains('focused')));
  addPlayer.addEventListener('click', () => {
    const player = availablePlayers.find((candidate) => !players.some((current) => current.number === candidate.number));
    if (!player) return;
    players.push({ ...player, name: 'ErAudio' });
    selected = players.length - 1;
    setMixerFocused(false);
    rebuildPlayers();
  });
  removePlayer.addEventListener('click', () => {
    if (!players.length) return;
    const player = players[selected];
    if (player.status === 'PLAYING' && player.audible
      && !window.confirm(`${player.number} ${player.name} is playing and audible in the simulated mix. Remove it?`)) return;
    players.splice(selected, 1);
    selected = players.length ? selected % players.length : -1;
    setMixerFocused(false);
    rebuildPlayers();
  });
  previous.addEventListener('click', () => select(selected - 1));
  next.addEventListener('click', () => select(selected + 1));
  carousel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && mixer.classList.contains('focused')) {
      event.preventDefault();
      setMixerFocused(false);
      return;
    }
    if (event.target instanceof HTMLInputElement
      || !players.length || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    select(selected + (event.key === 'ArrowRight' ? 1 : -1));
  });
  carousel.addEventListener('wheel', (event) => {
    if (!players.length || event.ctrlKey || event.metaKey || event.altKey || !event.deltaY
      || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    if (event.timeStamp - lastWheelAt > 400 || Math.sign(event.deltaY) !== Math.sign(wheelDistance)) {
      wheelDistance = 0;
    }
    lastWheelAt = event.timeStamp;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? stage.clientHeight : 1;
    wheelDistance += event.deltaY * unit;
    if (Math.abs(wheelDistance) >= 40) {
      select(selected + Math.sign(wheelDistance));
      wheelDistance = 0;
    }
  }, { passive: false });
  window.addEventListener('resize', render);
  rebuildPlayers();
})();
