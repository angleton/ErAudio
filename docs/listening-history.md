# Listening history

[Back to ErAudio](../README.md)

## Private listening history sync

See the [Cloudflare sync guide](../cloudflare/README.md) for why ErAudio uses Cloudflare and how to use cross-browser history sync.

TOP's **SEARCH** matches track titles, segment names, and video IDs (case-insensitive; all entered words must match). Search examines all history in the selected period, including entries beyond the 200-row display limit. The footer shows how many entries or matches are displayed.

Click **RANK**, **TRACK / SEGMENT**, **PLAYS** or **LISTENS**, **TIME**, or **DURATION** to sort; click again to reverse direction. **YOUR LISTENING** groups the count and TIME columns with a compact border legend instead of an extra header row, and coordinated highlighting on hover or keyboard focus. **TIME** is time listened in ErAudio, while the separate **DURATION** column is video duration in VIDEOS or segment duration in SEGMENTS. Unknown durations show `--` and sort last in either direction. To compare longer sets, select VIDEOS and sort DURATION; sort TIME or PLAYS to compare popularity. Rank always preserves each entry's popularity position by listening time within the selected period, regardless of search or sorting. Legacy counts marked `≥` are lower bounds, not complete counts. Search and sorting do not change playback or exported history.

The green bars behind TOP entries compare listening time within the selected period and view: the highest fills the row and the lowest positive time is a sliver. Equal positive times fill the row; entries without listening time have no bar. Bar lengths stay consistent when searching or sorting.

When sync is configured, select **?** in **TOP** to show history help, sync status, and shared-computer options. Sign-in and sign-out controls are in the main window.

Sign in with Google in the main window to connect **TOP** and **HIST**. Sign in with the same account in each browser to combine listening spans, play counts, and heat maps. The first sign-in for each account in a browser asks before copying existing local history. Declining keeps it local. ErAudio uploads video IDs, titles and timeline labels, played ranges, timestamps, playback-session identifiers, and counts to Cloudflare D1; there is no public view. History uses a Google identity token; optional YouTube access uses a separate OAuth access token.

After a successful sign-in, ErAudio remembers a reconnection preference and asks Google to reconnect on later visits or after history sign-in expires. Google may still require interaction, and the main-window button remains available. YouTube access is requested separately with **CONNECT YOUTUBE**. After YouTube has been connected in this browser, a successful Google history sign-in also makes a best-effort silent YouTube reconnection attempt, using the verified account email as a login hint. Expired permissions, browser popup restrictions, or multiple Google accounts may still require a manual **CONNECT YOUTUBE** click. Failed YouTube attempts never undo Google sign-in or prevent history sync; the two tokens remain separate.

The hosted app uses separate sign-ins to keep YouTube permission optional. An alternative combined authorization flow remains available for isolated testing; see the [Cloudflare guide](../cloudflare/README.md#testing-combined-google-and-youtube-authorization).

**SIGN OUT** in the main window clears both ErAudio account sessions and disables automatic Google reconnection until you sign in again. It does not sign you out of Google on other websites or revoke previously granted permissions. Tokens and the account login hint remain in page memory; browser storage contains only reconnection preferences, not tokens.

Only listening history is synced. Settings, saved locations, and the Local Videos list remain in browser storage and do not automatically follow your account. Browser storage is also separate between origins, such as `localhost` and the hosted site. Export saved locations or history if you want a backup.

For a shared computer, open **TOP**, select **?**, and choose **USE SHARED COMPUTER**. On a trusted phone, open [ErAudio](https://ericangleton.com/eraudio/) directly from a bookmark or by typing its address, rather than following a link from the shared computer. Sign in with Google in the main window on the phone, open **TOP** and **?**, choose **APPROVE SHARED COMPUTER**, and enter the displayed code within five minutes. The shared computer receives an ErAudio-only session for up to eight hours; Google credentials and the Google identity token stay on the phone. Pairing cancels automatic Google reconnection, and paired sessions cannot connect a YouTube account. The session can read and add listening history, but cannot clear it. Use **SIGN OUT** in the main window to end a shared session. On the phone, **REVOKE SHARED SESSIONS** ends all shared sessions for that account.

The shared session is held in page memory, so a reload requires approval again. Signing out attempts to sync and revoke the session, but a local history copy and any unsynced listens remain on the computer for later reconnection. A revoked or expired session also retains unsynced listens locally; reconnect to the same account to retry. Use a private browser window to reduce locally retained data, and verify Google itself is signed out if it was previously used there. A compromised computer can still misuse the ErAudio session and view or alter listening history while it is active; it cannot be made fully trustworthy by this feature.

Sync checks about once a minute while the page is in use, and when you open **TOP** or return online. It does not interrupt playback. If the network or service is unavailable after sign-in, new listens are saved in that account's local browser storage and retried. If automatic sign-in cannot reconnect after a reload or expiration, use the main-window Google button. While signed out, ErAudio shows and records only this browser's separate local history. Signing out hides the account history in the app; it does not erase its local database. Use separate browser profiles on a shared computer.

Period-specific play details require the updated history Worker. If the app connects to an older Worker, ordinary history continues to sync, while period details remain in the local account database and a sync warning is shown. Deploy the updated Worker to sync those details; no D1 schema migration is required.

Local MP3/WAV playback is not available yet. The history compatibility groundwork stores local-file records separately from the existing YouTube database so older app versions cannot mistake them for videos. Exports containing those records use format version 2; YouTube-only exports remain version 1. When local-file playback is added, its filename and content fingerprint may sync, but the file itself and its path must not be uploaded. Older Workers cannot sync local-file history.

While signed in, **EXPORT** includes the combined history, **IMPORT** adds to the active account history, and confirmed deletion under **MANAGE HISTORY** deletes it from the service. Other browsers see the deletion on their next sync; pending changes from before the clear cannot restore it. Any separate signed-out history is unaffected. Existing JSON imports deduplicate identical spans, but old backups only have per-video play counts, so copying the same old backup from multiple browsers may overcount plays.

