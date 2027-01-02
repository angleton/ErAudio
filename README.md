<h1><img src="./assets/desktop/eraudio.png" alt="" width="68" height="68" align="absmiddle"> <img src="./assets/brand/e.svg" alt="E" height="38" align="absmiddle">r<img src="./assets/brand/a.svg" alt="A" height="38" align="absmiddle">udio</h1>

**ErAudio:** /ɛr ˈɔdi.oʊ/ (“air-AW-dee-oh”)

*Quantify “I listen to this all the time” with ErAudio.*

**YouTube and local audio player with Pitchfork High-Granularity Control**

**No installation. No browser extension. No account required to start listening.**

Open [ErAudio](https://ericangleton.com/eraudio/) in your browser for Winamp-inspired YouTube playback, precise speed controls, and private listening statistics. Google sign-in is optional for history sync; live audio visualization and automatic BPM detection require permission to share the ErAudio tab's audio.

An optional Windows desktop beta is available from [GitHub Releases](https://github.com/angleton/ErAudio/releases/tag/desktop-2.20.1), including a [Windows x64 installer](https://github.com/angleton/ErAudio/releases/download/desktop-2.20.1/ErAudio.Desktop_2.20.1_x64-setup.exe). It is an early prerelease with the limitations described below.

Select the **?** button in the main title bar to open this documentation on GitHub.
Select **ABOUT** for a short description and the Privacy Policy. Errors appear when
they occur and remain visible until dismissed.

The [About page](https://ericangleton.com/about/) introduces Eric Angleton and
his projects. The published site's sitemap is generated from its public pages
and published blog posts. After deploying, a verified site owner can submit
`https://ericangleton.com/sitemap.xml` in
[Google Search Console](https://search.google.com/search-console) and use URL
Inspection to request indexing of the About page and player. Google controls
whether and when pages are indexed or appear in results.

When a newer published version is available, ErAudio checks when playback starts and shows a green refresh arrow in both the main and Listening History title bars. Select either arrow to refresh; updates are never forced.

**ErAudio’s TOP panel ranks both whole videos and specific segments by time actually played in ErAudio.** See which videos you listen to most and which parts you keep coming back to.

A retro YouTube audio web player interface inspired by the classic **Winamp 2.x skin**, branded as **ErAudio**, and paired with a **Pitchfork**-style playback speed control.

![ErAudio player showing saved locations, Pitchfork controls, videos, and chapters](./screenshot-ui.png)

*Earlier interface; playback is simulated for this screenshot.*

### Three ways to listen

YouTube, MP3, and WAV are all audio sources in ErAudio. Source badges distinguish them in listening history. YouTube videos use the **YT** queue; local files use **PL → LOCAL FILES**.

![Listening history with YouTube, MP3, and WAV badges above separate YouTube and local audio queues](./assets/audio-source-examples.png)

*Actual interface panels shown together with example history and queues; no playback is implied.*

---

## ▶️ Quick Start (no install needed)

1. **Open the player:** <https://ericangleton.com/eraudio/>
2. **Start listening:** Click **Open** and enter an ErAudio or YouTube link or video ID, or choose **OPEN LOCAL FILE** for MP3/WAV audio; no account needed. On later visits, the last video that played is selected and cued without playing automatically. Press **Play** to start it from the beginning. Previously added videos are still available in **YT**. The selection is stored in this browser; clearing site data removes it. Videos and local tracks played from playlists or history are restored individually, not with their original queue.
3. **Optional account features:** **Sign in with Google** in the main window connects **TOP** and **HIST** sync without requesting YouTube access. To browse your YouTube playlists, separately select **CONNECT YOUTUBE** and authorize read-only access. Google may show an unverified-app warning for YouTube access until that permission is verified. The app supplies a public Google client ID; **API SETUP** accepts a YouTube Data API key for public video information. See [YouTube API setup](#youtube-api-setup) and [listening history sync](#private-listening-history-sync).
4. **Show more windows:** **YT** opens the YouTube Videos window, **VID** shows the current video, **PL** opens chapters and the local audio queue, **DJ** opens the speed control, and **TOP** opens your listening history above the main player, ranked by total listening time. The main eject/Open control accepts ErAudio links, YouTube URLs or IDs and an **OPEN LOCAL FILE** action. In **PL**, choose **LOCAL FILES** and **+ ADD MP3 / WAV** to manage the queue; select a track to play it. The queue remembers titles but asks you to select files again after a reload. Playback support depends on the browser and audio encoding. Use the **−** button in an optional pane’s top-right corner to hide it, and its main-player button to reopen it. **VID** moves the YouTube video into a floating player without pausing. Drag its title bar, or focus it and use the arrow keys to move it. Drag the arrow at the video's bottom-right corner, or focus it and use arrow keys to resize; hold Shift for larger steps. The floating player starts at up to 480×270 when space permits. Its minimize button reduces it to 356×200.25 at 16:9, or 200×200 in narrow windows; YouTube may letterbox the video in the latter. The maximize button or **VID** returns it to the pane. Closing the floating player pauses YouTube playback; pressing Play opens the pane and resumes. For local audio, **VID** shows a large MP3 or WAV icon and directly hides or reopens the pane without interrupting playback.
5. **See live audio levels:** Follow [Enable live audio levels](#enable-live-audio-levels) to share audio from the ErAudio tab.

Drag the bottom edge of **PL** up or down to resize it, or focus the resize handle and use the arrow keys. Its height is saved in this browser.

> If Google warns that an app is unverified, review the app identity and requested permissions before proceeding. Don't continue if you don't recognize or trust the app. Google identity connects history sync; read-only YouTube account access is optional.

Use the Google button in its connection hint to sign in, or select anywhere on the YouTube hint to connect YouTube. The **×** button dismisses each hint instead. Dismissal lasts for the current page visit; disconnected features show their hints again on a later visit. On narrow screens, the YouTube hint appears after the Google hint is dismissed or sign-in completes.

### Link directly to a video

Put a YouTube video ID after `?`, for example: <https://ericangleton.com/?dwDQAdNgyCA>. The more descriptive <https://ericangleton.com/?video=dwDQAdNgyCA> works too. A path-style link such as <https://ericangleton.com/dwDQAdNgyCA> also opens that video. Add a starting position as seconds (such as `t=3019s`) or minutes and seconds (`t=50:19`); both forms also work on `eraudio.ericangleton.com` share links. Right-click **Play** (or focus it and press Shift+F10) to toggle autoplay; a green trace around the play or pause symbol means it is on. Selecting a saved location starts playback when autoplay is on, or waits at that position when it is off. Copied links include the setting as `autoplay=1` or `autoplay=0`, overriding the recipient's default when the link opens. Links without the option use the recipient's default, which is on initially. If the browser blocks autoplay, press **Play** or **Space** with focus in ErAudio; if playback is still blocked, click the video itself. A link opened in a background tab is cued rather than played. Opening a link directly does not add the video to Local Videos; pasting it into **Open** does.

Right-click a **YT**, **PL**, **TOP**, or **HIST** entry, or a saved location on the position bar or in **LOCATIONS**, and choose **COPY ERAUDIO LINK** or **COPY YOUTUBE LINK**. ErAudio links use `eraudio.ericangleton.com` to provide video titles and thumbnails to social previews before opening the player. Links to segments, markers, and history entries include their starting position; ErAudio saved-location links preserve the full timestamp, while YouTube links use whole seconds. YouTube may seek approximately. Local audio files cannot be shared this way.

### Prefer to run the web player locally?

1. On this page, click the green **Code** button, then **Download ZIP**, and unzip it.
2. Open a terminal in the unzipped folder and run `py -m http.server 8000` (Windows; needs [Python](https://www.python.org/downloads/)).
3. Visit <http://localhost:8000> in your browser.

Pasting links works this way. For YouTube API features, configure your own credentials and authorize `http://localhost:8000` as described below.
Opening the HTML file directly can cause YouTube player error 153; use the local
web server instead.

## Windows desktop beta

The optional Rust/Tauri desktop app shares the browser player's interface and code. This early beta is a work in progress: installed-app behavior and history sync still need verification, and the installer is not Windows code-signed. Experimental desktop audio capture starts automatically for the visualizer and BPM. Continue using the browser player for normal use.

On desktop, YouTube playback pauses if the window is minimized, including while the floating player is open. Local audio is not subject to that video-visibility safeguard. These safeguards still need installed-app verification and do not establish overall YouTube policy compliance.

Visualizer fullscreen keeps the video visible in its floating player. If the video pane scrolls mostly out of view during playback, the player floats automatically. Playback pauses when the page is in a background tab, the player cannot be kept visible, or a modal dialog opens; it does not resume automatically. Dialogs temporarily hide the player so their contents and backdrop do not cover it. **API SETUP** instead opens beside the video when space permits. If it must pause playback for lack of space, immediately closing it without another interaction resumes the same video only when the player is visible again.

See the [desktop guide](./desktop/README.md) for development, build, and installer details, and the [beta release notes](https://github.com/angleton/ErAudio/releases/tag/desktop-2.20.1) for known limitations.
See [updates and release signing](./updates/README.md) for web refresh detection,
desktop update recovery, and the GitHub Actions signing-key and publication process.

## Guides

- [Player controls, playback, BPM, and visualizer](./docs/player-guide.md)
- [Classic Winamp skins](./skin/README.md)
- [Listening history, backups, sync, and shared computers](./docs/listening-history.md)
- [YouTube API and account playlist setup](./docs/youtube-setup.md)
- [Development, website publishing, and deployment](./docs/development.md)
- <a name="salesforce-issue-tracker"></a>[Salesforce issue tracker](./salesforce/README.md)
- [Desktop beta](./desktop/README.md), [BPM detection](./bpm/README.md), and [visualizer customization](./visualizer/README.md)

### Enable live audio levels

See [audio sharing and live BPM instructions](./docs/player-guide.md#enable-live-audio-levels). The browser grants access to the selected tab's audio and video; ErAudio stops the video track and analyzes audio locally.

### Private listening history sync

History stays in browser storage unless you choose to sync it. Signing out does not delete history, and local storage is not a backup. See [history, backups, sync, and shared-computer guidance](./docs/listening-history.md#private-listening-history-sync).

## Stack & Capabilities

* **Browser player:** HTML, CSS, and JavaScript provide the interface, player state, playlists, keyboard controls, visualizer, and BPM detection. The main experience does not require an installation or browser extension.
* **YouTube playback:** **Open** accepts a video ID or URL. With optional read-only YouTube authorization, the **YT** pane can also browse the user's playlists. Playback uses the embedded YouTube player and the visible **VID** pane.
* **Local audio:** **PL** contains an MP3/WAV queue alongside YouTube chapters. Files stay on the device; file names and content fingerprints are included in listening history and may sync if you sign in. Full paths and audio bytes are not sent to the history service.
* **Playback and analysis:** The YouTube IFrame Player API provides supported playback rates, but the actual rate may differ from the requested value. In the browser, live visualization and automatic BPM use audio shared from the ErAudio tab with the user's permission. The embed does not provide independent pitch and tempo controls or stream bitrate/sample-rate readouts.
* **Listening history:** History is stored locally, with optional Google sign-in and Cloudflare Worker/D1 sync. Signing out does not delete it.
* **Windows desktop beta:** The optional Rust/Tauri app reuses the browser interface in WebView2. It automatically starts experimental, isolated audio capture for the visualizer and automatic BPM. Automatic update installation remains disabled. See the [desktop guide](./desktop/README.md) for limitations.

Possible future work includes exploring a [Rust/WebAssembly BPM detector](https://github.com/angleton/ErAudio/issues/30) and broader YouTube discovery, subject to API and policy requirements. A browser extension could identify audible tabs but would not provide exact audio routing; it is not required for ErAudio. Transparent or click-through desktop windows would require native support and are not currently provided.

## Product Direction
Keep ErAudio a compact, keyboard-friendly YouTube listening experience in the browser, with an optional desktop app. The default player is resizable; classic skins use their fixed original dimensions. Preserve the visible video player, fine-grained speed controls, and user control over listening history as the project develops.

---

## 🖥️ Run Locally

The web player is a static HTML/CSS/JavaScript project; basic playback does not require a build or account. See [local development](./docs/development.md) for details.

### Option 1: Open the file directly

Open `index.html` in a browser. Some features require HTTPS or a local HTTP server; see [local development](./docs/development.md#option-1-open-the-file-directly).

### YouTube API setup

See [YouTube API setup](./docs/youtube-setup.md) for credentials, public chapters, and optional read-only account playlists. Basic video links work without these credentials.

#### Public video chapters

See [public video chapters](./docs/youtube-setup.md#public-video-chapters).

#### YouTube account playlists

See [YouTube account playlists](./docs/youtube-setup.md#youtube-account-playlists).

### Option 2: Use a local HTTP server

Run `py -m http.server 8000` from the project folder and visit <http://localhost:8000>. See [local HTTP server instructions](./docs/development.md#option-2-use-a-local-http-server) for alternatives.

## Development and site operations

The [development guide](./docs/development.md) covers the repository, local setup, site and blog publishing, Salesforce tracker, security scanning, and Worker deployment. The site build clears `dist/` before recreating it.

### Build and preview the unified site

See [site build and preview instructions](./docs/development.md#build-and-preview-the-unified-site).

### Automate Worker deployments with GitHub Actions

See [Worker deployment automation](./docs/development.md#automate-worker-deployments-with-github-actions).

## Privacy and security

Read the [ErAudio Privacy Policy](https://ericangleton.com/privacy.html) and the [hosting and security notes](./docs/development.md#privacy-and-website-hosting). GitHub CodeQL and Dependabot scan the repository.
