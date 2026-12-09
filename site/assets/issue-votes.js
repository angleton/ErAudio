(() => {
  'use strict';

  const endpoint = 'https://eraudio-history.angleton.workers.dev';
  const googleClientId = '496741257133-nabe9n84t4vfh2fdp8foiqg399n0ueth.apps.googleusercontent.com';
  // Set to the ErAudio vote GitHub OAuth app client ID to enable GitHub sign-in.
  const githubClientId = 'Ov23lief28muv6BFLbKK';
  const youtubeScope = 'https://www.googleapis.com/auth/youtube.readonly';
  const issueLink = /^https:\/\/github\.com\/angleton\/ErAudio\/issues\/(\d+)\/?$/;
  const voterKey = 'eraudio-issue-voter';
  const githubSessionKey = 'eraudio-vote-github-session';
  const githubStateKey = 'eraudio-vote-github-state';

  const state = {
    google: null, // Google ID token, page memory only.
    youtube: null, // YouTube access token, page memory only.
    github: null, // { token, login, expiresAt } persisted in this browser.
    buttons: new Map(),
    refresh: null,
  };

  function read(key, storage = localStorage) {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  function write(key, value, storage = localStorage) {
    try {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    } catch {
      // Votes still work without persistent storage.
    }
  }

  function voterId() {
    let id = read(voterKey);
    if (!id) {
      id = crypto.randomUUID();
      write(voterKey, id);
    }
    return id;
  }

  function credentials() {
    const extra = {};
    if (state.google) extra.google = state.google;
    if (state.youtube) extra.youtube = state.youtube;
    if (state.github) extra.githubSession = state.github.token;
    return extra;
  }

  function weight() {
    return 1 + 3 * Object.keys(credentials()).length;
  }

  function render(button, count, voted) {
    button.textContent = `\u25B2 ${count}`;
    button.classList.toggle('voted', voted);
    button.title = voted
      ? 'You voted for this issue. Select again with stronger sign-in to boost it, or with the same sign-in to remove it.'
      : `Vote for this issue to be implemented next. Your vote counts \u00D7${weight()}.`;
  }

  function loadGithubSession() {
    try {
      const session = JSON.parse(read(githubSessionKey) ?? 'null');
      if (session?.token && session?.login && session.expiresAt > Date.now() / 1000) state.github = session;
      else write(githubSessionKey, null);
    } catch {
      write(githubSessionKey, null);
    }
  }

  async function completeGithubReturn() {
    const url = new URL(location.href);
    const code = url.searchParams.get('code');
    const returnedState = url.searchParams.get('state');
    if (!code || !returnedState) return;
    const expected = read(githubStateKey, sessionStorage);
    write(githubStateKey, null, sessionStorage);
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    history.replaceState(null, '', url);
    if (!expected || expected !== returnedState) return;
    const response = await fetch(`${endpoint}/github-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!response.ok) return;
    const session = await response.json();
    state.github = session;
    write(githubSessionKey, JSON.stringify(session));
  }

  function startGithubSignIn() {
    const nonce = crypto.randomUUID();
    write(githubStateKey, nonce, sessionStorage);
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', githubClientId);
    url.searchParams.set('redirect_uri', location.origin + location.pathname);
    url.searchParams.set('state', nonce);
    location.assign(url);
  }

  function loadGis() {
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.append(script);
    });
  }

  function buildPanel(list) {
    const panel = document.createElement('div');
    panel.className = 'vote-boost';
    const status = document.createElement('p');
    const accounts = document.createElement('div');
    accounts.className = 'vote-boost-accounts';
    panel.append(status, accounts);
    list.after(panel);

    const googleSlot = document.createElement('span');
    const googleStatus = document.createElement('span');
    googleStatus.className = 'vote-boost-status';
    const youtubeButton = document.createElement('button');
    youtubeButton.type = 'button';
    youtubeButton.className = 'issue-vote';
    const githubButton = document.createElement('button');
    githubButton.type = 'button';
    githubButton.className = 'issue-vote';
    accounts.append(googleSlot, googleStatus, youtubeButton, githubButton);

    const refresh = () => {
      status.textContent = `Anonymous votes count \u00D71. Signed-in votes count more \u2014 yours currently count \u00D7${weight()}. `
        + 'Already voted? Select the \u25B2 again after signing in to boost it.';
      googleSlot.style.display = state.google ? 'none' : '';
      googleStatus.textContent = state.google ? '\u2713 Google connected' : '';
      youtubeButton.textContent = state.youtube ? '\u2713 YouTube connected' : 'Connect YouTube';
      youtubeButton.disabled = Boolean(state.youtube);
      githubButton.textContent = state.github ? `\u2713 GitHub: ${state.github.login}` : 'Sign in with GitHub';
      githubButton.disabled = Boolean(state.github);
      githubButton.style.display = githubClientId || state.github ? '' : 'none';
      for (const button of state.buttons.values()) {
        if (!button.classList.contains('voted')) {
          button.title = `Vote for this issue to be implemented next. Your vote counts \u00D7${weight()}.`;
        }
      }
    };
    state.refresh = refresh;
    refresh();

    githubButton.addEventListener('click', startGithubSignIn);
    loadGis().then((loaded) => {
      if (!loaded || !globalThis.google?.accounts) return;
      try {
        google.accounts.id.initialize({
          client_id: googleClientId,
          callback: ({ credential }) => {
            if (credential) state.google = credential;
            refresh();
          },
        });
        google.accounts.id.renderButton(googleSlot, { type: 'standard', size: 'medium', text: 'signin_with' });
        const tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: googleClientId,
          scope: youtubeScope,
          callback: (reply) => {
            if (reply?.access_token) state.youtube = reply.access_token;
            refresh();
          },
        });
        youtubeButton.addEventListener('click', () => tokenClient.requestAccessToken());
      } catch {
        // Google sign-in stays unavailable; anonymous voting keeps working.
      }
    });
    return refresh;
  }

  async function main() {
    loadGithubSession();
    await completeGithubReturn().catch(() => {});

    const links = [...document.querySelectorAll('a[href*="github.com/angleton/ErAudio/issues/"]')]
      .map((anchor) => ({ anchor, issue: Number(issueLink.exec(anchor.href)?.[1]) }))
      .filter(({ issue }) => Number.isSafeInteger(issue) && issue > 0);
    if (!links.length) return;

    const response = await fetch(`${endpoint}/issue-votes?voter=${voterId()}`);
    if (!response.ok) return;
    const { counts, voted = [] } = await response.json();

    let list = null;
    for (const { anchor, issue } of links) {
      if (!(issue in counts)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'issue-vote';
      state.buttons.set(issue, button);
      render(button, counts[issue], voted.includes(issue));
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          // Retries once anonymously when a sign-in has expired, so the vote still lands.
          for (let attempt = 0; attempt < 2; attempt++) {
            const reply = await fetch(`${endpoint}/issue-votes`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ issue, voter: voterId(), ...credentials() }),
            });
            if (reply.status === 401) {
              state.google = null;
              state.youtube = null;
              state.github = null;
              write(githubSessionKey, null);
              state.refresh?.();
              continue;
            }
            if (reply.ok) {
              const result = await reply.json();
              render(button, result.count, result.voted);
            }
            break;
          }
        } catch {
          // Leave the current count when the vote service is unreachable.
        } finally {
          button.disabled = false;
        }
      });
      anchor.after(' ', button);
      list = list ?? anchor.closest('ul, ol');
    }
    if (list) buildPanel(list);
  }

  main().catch(() => {
    // Without the vote service the post remains a plain list of issue links.
  });
})();
