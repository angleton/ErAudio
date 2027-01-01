# YouTube API setup

[Back to ErAudio](../README.md)

The app does not ship a YouTube Data API key or read `config.js`. When history sync is configured, its public Google client ID is also the default for optional **CONNECT YOUTUBE** authorization. Each user can enter a YouTube API key or override the YouTube client ID through **API SETUP**; opening **PL** without usable credentials also opens the setup dialog. Both fields are optional. Saving settings does not sign you in. Use **API SETUP** again to change a value or clear a field and save to remove the browser override. Changing or removing the client ID ends the current YouTube session and disables its saved reconnection preference, without signing out of history sync. Without history sync configuration, the original **YOUTUBE LOGIN** flow remains available and requires your own client ID.

Click outside **YOUTUBE API SETUP** or press **CANCEL** to close it without saving changes.

The values are stored unencrypted in the browser's local storage for this site and browser profile, not in project files or GitHub. They are accessible to scripts running on the same origin, browser extensions, and people with access to the profile. Clearing browser site data removes them. The API key is sent to Google for API requests and the client ID is sent to Google for sign-in; use website and API restrictions, and do not enter a client secret. Saving requires browser storage; if it is blocked, the app reports the failure and does not change the settings.

If you previously created a local `config.js`, it is no longer used. It remains on your computer and may still be served by a local web server until you remove it yourself.

## Public video chapters

Public video descriptions can be retrieved without sign-in using your own YouTube Data API key:

1. In [Google Cloud Console](https://console.cloud.google.com), create or select a project and enable **YouTube Data API v3** under **APIs & Services → Library**.
2. Under **APIs & Services → Credentials**, create an API key. Restrict its API access to **YouTube Data API v3** and its website access to the sites you use, such as `https://ericangleton.com/*`, `https://audio.ericangleton.com/*`, and `http://localhost:8000/*`.
3. Open **API SETUP** in ErAudio, enter the key and save. Monitor your Google Cloud quota and usage.
4. Use the app over HTTP or HTTPS from an allowed website. Direct `file://` use may not supply a referrer accepted by a restricted key.

The YouTube Data API has a quota; a request can also fail because of key restrictions, network errors, or video availability. The Video Chapters or Timestamps window reports failures for the current video. A successful lookup with no timestamps is not an error. Reopen the video or reload the page to retry a failed lookup.

When a video's description loads successfully but contains no timestamps, ErAudio checks up to 50 relevance-ordered top-level YouTube comments for a possible tracklist. It looks for at least three distinct, labeled timestamps, then chooses the most-liked plausible comment in that sample (using relevance order to break ties). This is a heuristic, not a verified tracklist, and neither pinned comments nor the most-liked comments across the whole video are guaranteed to appear. The list identifies its commenter and links back to the original; comments and their extracted timestamps are not stored in listening history. Disabled comments and comment request failures are reported in the PL pane without changing playback or saved locations.

## YouTube account playlists

An OAuth client ID is needed for account playlists, not for public chapters when you use an API key. The hosted app supplies a default; you can configure your own using the steps below. Sign in with Google in the main window, then choose **CONNECT YOUTUBE**. On deployments without history sync, use **YOUTUBE LOGIN** instead. **Local Videos** is always the first option in the Videos window's **PLAYLISTS** dropdown, including while signed out. After connecting YouTube, select one of the account's playlists to load its videos. These playlists are read-only: their videos do not replace or get saved to Local Videos, and add/remove controls are available only in the local list. The main **Open** control adds a video to Local Videos and switches the view there.

Account playlists are listed alphabetically after Local Videos. Type in **FIND** to filter playlist names as you type; matching ignores case. Filtering does not change the current playlist or interrupt playback, so the current selection remains displayed even if it does not match. Clear the filter to show all playlists again.

Switching the visible list does not interrupt playback; in VIDEOS mode, **Next** and **Previous** follow the playlist that started the current video. YouTube lists are fetched again when selected. Video durations load separately without playing the videos; they show `--:--` while loading or when unavailable. If duration lookup fails, the list remains available and a message is shown. Unavailable items without a video ID are omitted and reported, and videos that cannot be embedded may still fail to play. If playlist loading fails, the previous list remains visible. Local Videos is stored in this browser's storage and may be lost if site data is cleared.

YouTube authorization can also retrieve video descriptions. With history sync configured, automatic YouTube reconnection is attempted only after Google sign-in succeeds and this browser has previously connected YouTube. Without history sync, the original page-load authorization attempt remains available for a configured client ID.

1. In [Google Cloud Console](https://console.cloud.google.com), create a project (or choose an existing one).
2. Under **APIs & Services → Library**, enable **YouTube Data API v3**.
3. Under **APIs & Services → OAuth consent screen** (**Google Auth Platform** in newer consoles):
   - Choose **External** as the user type, then enter the app name and a support email.
   - Add the scope `https://www.googleapis.com/auth/youtube.readonly`.
   - While the app is in **Testing** mode, only accounts listed under **Test users** (up to 100) can sign in. Add any accounts you want to use before verification.
4. Under **Credentials → Create credentials → OAuth client ID**, choose **Web application**. Under **Authorized JavaScript origins**, add every origin the app is served from, exactly (scheme, host and port; no trailing slash or path):
   - `https://ericangleton.com` for the unified site
   - `https://audio.ericangleton.com` for the legacy app host
   - `http://localhost:8000` for local runs (see [local HTTP server](./development.md#option-2-use-a-local-http-server))

   Google sign-in does not work from `file://`, and no redirect URI is needed. Origin changes can take a few minutes to apply.
5. In **API SETUP**, enter the client ID (ending in `.apps.googleusercontent.com`) and save. Do not enter the client secret. Click **CONNECT YOUTUBE** after Google sign-in, or **YOUTUBE LOGIN** on a deployment without history sync, to authorize your account.
6. If other accounts need access to your OAuth client, add them as test users or complete Google's publishing and verification process. The `youtube.readonly` scope is sensitive; Google's verification requirements apply.

Troubleshooting:
- `origin_mismatch` / `redirect_uri_mismatch`: the page's origin is not in step 4 exactly as written.
- `access_denied`: the account is not a test user (step 3) and the app is not yet verified.
- If settings cannot be saved, check that browser storage is enabled for the site.

Without a client ID, pasting a YouTube link still works, but account playlists are unavailable. Chapter/timestamp detection still works for public videos if an API key is configured.

