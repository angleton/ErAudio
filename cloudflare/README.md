# Cloudflare listening history sync

Browser storage is local to each browser and origin. ErAudio uses a Cloudflare
Worker and D1 database to share listening history across browsers and devices
when you sign in with the same Google account. GitHub Pages hosts the static
app; Cloudflare provides the authenticated API and persistent database it
cannot provide on its own.

The same Worker can relay public GitHub Issues to the Salesforce portfolio
tracker and accept authenticated Salesforce edits back to GitHub. See the
[GitHub/Salesforce issue sync guide](issue-sync.md) for its separate
credentials, D1 migration, webhook, retry behavior, and Salesforce setup.

## Video share previews

The separate `eraudio-share` Cloudflare Pages project serves share links from
`eraudio.ericangleton.com`. Its [worker](share/_worker.js) fetches public
YouTube oEmbed metadata on request and returns video-specific Open Graph
metadata before redirecting browsers to the GitHub Pages player. It does not
store preview metadata in D1. A failed metadata request produces an error page
with a link to the player. Social platforms decide how to render and cache the
preview; inline playback is not guaranteed.

The subdomain is attached to the Pages project under **Custom domains**.
Squarespace DNS must contain a `CNAME` record named `eraudio` pointing to
`eraudio-share.pages.dev`; the parent domain's nameservers and other DNS
records do not need to change. Do not enable the copied share URLs until the
custom domain and HTTPS certificate are active.

Pushes changing the share worker or its test deploy it through
`.github/workflows/deploy-share-preview.yml`. Configure the
`CLOUDFLARE_PAGES_API_TOKEN` GitHub Actions secret with a token scoped to
Cloudflare Pages edit access for this account; the workflow reuses the existing
`CLOUDFLARE_ACCOUNT_ID` secret. The history Worker retains its separate token. Run
`node --test tests\share-preview.test.mjs` to test previews without calling
YouTube or Cloudflare.

## Blog issue voting

The Worker also serves roadmap voting for blog posts. `GET /issue-votes`
returns weighted vote totals for the issue numbers listed in the
`VOTE_ISSUES` variable in [wrangler.toml](wrangler.toml), and `POST
/issue-votes` toggles one vote per browser-generated voter ID. Anonymous
votes count once. A vote submitted with a verified Google sign-in, GitHub
sign-in, or YouTube authorization adds three to its weight per account, so a
vote with all three counts ten. Verified identities are stored with each
vote and logged in an append-only `issue_vote_log` table — for Google, the
pseudonymous account hash plus the verified email and profile name; for
GitHub, the account ID and username; for YouTube, the channel ID and title.
This supports reverse-looking up a vote's account holder and aggregating
per-account participation (for example a leaderboard of top voters); the
log has per-account indexes for those queries. Identities also count each
account once per issue across browsers.
Voting again
with stronger credentials upgrades an existing vote in place; voting again
with the same credentials removes it. Anonymous voting remains open by
design: a reader who clears browser storage can vote again, so treat
anonymous counts as a signal rather than a tally. Only allowlisted issue
numbers accept votes; update `VOTE_ISSUES` and redeploy the Worker to change
which issues are votable.

Google sign-in and YouTube verification reuse the existing `GOOGLE_CLIENT_ID`.
GitHub sign-in uses the **ErAudio vote** GitHub OAuth app (client ID
`Ov23lief28muv6BFLbKK`, managed in the repository owner's GitHub developer
settings). Its redirect URI is `https://ericangleton.com/blog/` with
wildcard matching enabled so blog post paths are covered. GitHub also allows
matching subdomains when wildcard matching is enabled, so all matching
subdomains must remain under your control. Device flow is off and expiring
user access tokens are on. The Worker uses the GitHub
access token once, to read the account ID and username, and discards it.
`POST /github-session` exchanges the OAuth code server-side and returns a
30-day voting session token; the Worker stores only a hash of it.

The OAuth app credentials are configured as Worker secrets
(`GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET`), and the client
ID is also set in the `githubClientId` constant in
[site/assets/issue-votes.js](../site/assets/issue-votes.js); the GitHub
button stays hidden wherever that constant is empty. For a separate
deployment, create your own OAuth app with the same settings, set both
secrets with `npx wrangler secret put`, and update the constant.

The issue-votes migration is complete for the existing deployment; do not
rerun it. For a separate deployment, apply
[issue-votes-schema.sql](issue-votes-schema.sql) **once** before deploying a
Worker with voting enabled:

```powershell
npx wrangler d1 execute eraudio-history --remote --file issue-votes-schema.sql
```

### Manage voting

Run these from the `cloudflare` directory. Writes to the production
database are immediate and unversioned, so double-check `--remote` commands.

- **Make a new post's issues votable:** add the issue numbers to
  `VOTE_ISSUES` in [wrangler.toml](wrangler.toml) and push (the Worker
  redeploys automatically). Link the issues in the post as
  `https://github.com/angleton/ErAudio/issues/<number>` and include the
  vote script tag used in existing posts. Removing a number hides its
  button and excludes it from totals without deleting recorded votes.
- **View current totals:**

  ```powershell
  npx wrangler d1 execute eraudio-history --remote --command "SELECT issue_number, count(*) AS votes, sum(weight) AS total FROM issue_votes GROUP BY issue_number ORDER BY total DESC"
  ```

- **Reverse-look up who voted on an issue:**

  ```powershell
  npx wrangler d1 execute eraudio-history --remote --command "SELECT voter, google_email, google_name, github_login, youtube_title, weight, voted_at FROM issue_votes WHERE issue_number = 5"
  ```

- **Audit history, including removed votes:** query `issue_vote_log` the
  same way; it is append-only and has `action` (`vote`/`unvote`) and
  `logged_at` columns, with per-account indexes for participation
  aggregation (see the leaderboard sketch in
  [issue #31](https://github.com/angleton/ErAudio/issues/31)).
- **Remove abusive votes:** delete the rows from `issue_votes` (totals
  update immediately); leave `issue_vote_log` intact as the audit record.
- **Revoke GitHub voting sessions:** delete rows from `vote_sessions`
  (all of them, or by `github_login`). Affected voters sign in again.
- **Rotate the GitHub client secret:** generate a new secret on the OAuth
  app page, run `npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET`, then
  revoke the old secret on GitHub. Existing voting sessions keep working;
  only new sign-ins use the secret.

The blog includes [site/assets/issue-votes.js](../site/assets/issue-votes.js),
which adds a vote button after each ErAudio issue link in a post when the
issue is in the allowlist, plus a sign-in panel for boosting vote weight.
Without the Worker or JavaScript, posts remain plain issue links. Vote
logging is described in the [privacy policy](../privacy.html).

The Worker verifies Google ID tokens and keeps accounts separate. It stores
video IDs, titles, timeline labels, played ranges, timestamps, playback
session identifiers, and counts in D1. History is not publicly browsable.
History sync does not require YouTube permission. The hosted app uses separate
Google history sign-in and optional YouTube authorization.
See the [privacy policy](../privacy.html) for more information.

Only listening history is synced. Settings, saved locations, and the Local
Videos list stay in browser storage, which is separate for each browser
profile and site origin. Use history and location exports for backups.

## Use the existing sync service

1. Open ErAudio over HTTPS, or run it locally at `http://localhost:8000`
   using the [local server instructions](../docs/development.md#option-2-use-a-local-http-server).
2. In the main window, select **Sign in with Google**.
   Google identity connects **TOP** and **HIST** without YouTube permission.
   Select **CONNECT YOUTUBE** separately if you want account playlists.
   If prompted, choose whether
   to copy that browser's existing local history into your account.
3. Sign in with the same Google account in another browser or browser profile.
   Listen in one browser and check **TOP** in the other after it syncs.

Sync runs about once a minute while the page is in use, and when you open
**TOP** or **HIST**, or return online. **HIST** shows the same synced history
as chronological playback sessions rather than TOP's popularity rankings;
no separate database or migration is needed. Signed-out history remains local
to that browser. If the service is unavailable while signed in,
new listens are saved locally and retried. After a reload or sign-in
expiration, ErAudio attempts Google reconnection if you previously signed in.
If Google requires interaction, use the main sign-in button. While signed out, history remains
separate in that browser. Confirmed deletion under **MANAGE HISTORY** while signed in deletes account history
from the service; other browsers receive the deletion on their next sync.
Select **?** under **TOP** for sync status and help.

In the separate-sign-in flow, after Google history sign-in succeeds, ErAudio
attempts silent YouTube reconnection only if this browser previously connected
YouTube, using the verified account email as a login hint. **CONNECT YOUTUBE** remains available for first-time
consent or when browser or Google restrictions prevent automatic connection.
History sync does not depend on YouTube permission or a successful connection.
Identity and YouTube access tokens stay separate and in page memory. In this
separate-sign-in flow, the YouTube token is never sent to the Worker.
The combined flow below exchanges the authorization code at the
Worker instead. Signing out from the main
window clears both ErAudio sessions and disables automatic Google
reconnection until you sign in again; it does not sign out of Google elsewhere.

### Shared computers

On the shared computer, open **TOP**, select **?**, and choose **USE SHARED
COMPUTER**. On a trusted phone, open your ErAudio deployment directly from a
bookmark or by typing its address; don't follow a link from the shared computer.
Sign in with Google in the main window, open **TOP** and **?**, select **APPROVE SHARED COMPUTER**,
and enter the displayed code within five minutes.
The phone sends approval to the Worker; the shared computer never receives the
Google identity token. Its separate session can read and add history for up to
eight hours, but cannot clear account history or approve other sessions. Only
approve a computer you recognize. **REVOKE SHARED SESSIONS** on a trusted
Google-signed-in device revokes all paired sessions for that account.

Starting pairing cancels automatic Google reconnection. A paired session
cannot connect a YouTube account.

The session token stays in page memory; reloading or closing the page requires
approval again. Use **SIGN OUT** in the main window to end a paired session;
ErAudio attempts to sync and revoke the session.
If revocation fails, revoke sessions from the trusted device. A local account
history copy and any unsynced listens remain on the shared computer, including
after expiry or revocation; reconnect to the same account to retry. Closing a
private browsing session generally removes its local data, including unsynced
listens. A compromised shared computer can still steal an active ErAudio
session and read or alter history, so never enter your Google credentials there.

### Shared-computer pairing schema

The pairing-schema migration is complete for the existing deployment. No further
database action is needed for it. The migration creates session tables and
indexes without replacing the existing history schema.

For a separate deployment whose D1 database does not yet have the pairing
schema, apply [pairing-schema.sql](pairing-schema.sql) before deploying the
Worker and publishing the updated app. From the `cloudflare` directory, using
the correct database name:

```powershell
npx wrangler d1 execute eraudio-history --remote --file pairing-schema.sql
```

Do not rerun this migration against the existing deployment or rerun
`history-schema.sql` against an existing database. Automatic Worker deployment
does not apply migrations.

## Testing combined Google and YouTube authorization

The hosted app uses separate sign-in. An isolated deployment can enable combined
authorization; its Worker must support
the combined endpoint and have the matching OAuth client secret configured.
Do not deploy or alter the production Worker without approval. An isolated test
uses a separate Worker, database and Google OAuth client. The Google web client
must allow the test app's exact origin and the `youtube.readonly` scope, and
test accounts must be permitted by its consent screen.

### Local test on a development computer

See the [local testing guide](./local-testing/README.md) for a step-by-step
isolated test without deploying the site or touching production history.

### Separate hosted test

1. Configure and deploy a separate Worker and D1 database using the steps
   below. Set its `APP_ORIGINS` and `GOOGLE_CLIENT_ID` to the test values.
2. Store the matching OAuth client secret as the Worker secret
   `GOOGLE_CLIENT_SECRET` using `wrangler secret put` with your separate
   Worker's configuration. Never put it in the repository or app settings.
3. In the **test copy** of `ErAudio.json`, set `historySync.endpoint` and
   `historySync.googleClientId` to the test values and add
   `"combinedGoogleSignIn": true` inside `historySync`. Do not commit test
   endpoints or secrets to the production configuration.
4. Serve the test copy from the authorized origin. Select **AUTHORIZE GOOGLE
   AND YOUTUBE**, complete Google's consent, and verify TOP sync, playlists,
   sign-out, partial and denied consent, TOP-only fallback, and reconnection
   after a reload.

The Worker exchanges the one-time authorization code with Google and returns
the identity token and, only when YouTube permission is granted, the YouTube
access token to the browser. It validates the identity token and checks the
YouTube scope, and does not retain the access or refresh token. A partial
grant returns `accessToken: null`, allowing TOP to connect without YouTube.
Popup failures, denied identity consent, or Worker errors offer an explicit
**Sign in with Google** fallback for TOP only. Connecting YouTube afterward
starts from a separate click, never from the identity callback.

Tokens stay in page memory. Reconnection preferences ask Google to reconnect
TOP after reload or expiry; YouTube reconnection is attempted only after
previous YouTube consent and verified Google history sign-in. A failed
YouTube reconnection leaves TOP connected and offers **CONNECT YOUTUBE** in
the same account-control location. Google may still require a manual click.

The test Worker needs the new code and its client secret before the flag is
enabled. Its CORS preflight must allow `X-Requested-With`. No database
migration is needed for an existing test database. A
Google account and a real isolated deployment are required to validate the
actual popup and consent flow; automated tests use mocks.

Keep the `fetch_redirect_error` compatibility flag in [wrangler.toml](wrangler.toml):
Google token exchanges reject redirects and require this flag with the current
compatibility date.

## Configure your own deployment

The repository is already configured for its existing Worker and database.
These steps are for setting up or replacing a deployment, not for normal use.
Do not create a new database or apply the initial schema to an existing one
unless you intend to set up a separate deployment.

1. In Google Cloud, create a **Web application** OAuth client for Google
   Identity Services. Add each app origin to **Authorized JavaScript origins**,
   including `http://localhost:8000` for local testing. Origins must match
   exactly, including scheme and port, with no path or trailing slash. If the
   consent screen is in testing mode, add your test accounts.
2. In a terminal, change to the `cloudflare` directory and sign in:

   ```powershell
   npx wrangler login
   ```

3. For a new database, run the following and update the existing
   `[[d1_databases]]` block in [wrangler.toml](wrangler.toml) with the returned
   database name and ID. Keep its binding as `HISTORY_DB`; do not add a second
   binding line.

   ```powershell
   npx wrangler d1 create eraudio-history
   ```

4. In [wrangler.toml](wrangler.toml), set `APP_ORIGINS` to the comma-separated
   exact origins allowed to call the Worker and set `GOOGLE_CLIENT_ID` to your
   Google web client ID. Include `http://localhost:8000` if you want to sync
   while running locally.
   The desktop prototype additionally needs its Google Desktop client ID in
   `GOOGLE_DESKTOP_CLIENT_ID`, `https://tauri.localhost` in `APP_ORIGINS`, and
   its Desktop client secret stored as the Worker secret
   `GOOGLE_DESKTOP_CLIENT_SECRET` using `npx wrangler secret put`. Never place
   the secret in source, the desktop app, or chat. Desktop authorization uses
   the system browser and a loopback callback; its refresh token is returned
   to the desktop app, not stored by the Worker. The existing Worker has the
   desktop client ID and origin configured, and the secret name is present;
   the live Google sign-in and history flow still need end-to-end verification.
5. Apply the initial history schema and pairing schema to the **new** database,
   then deploy the Worker. Run these commands separately from the `cloudflare`
   directory, waiting for each to finish successfully. Replace `eraudio-history`
   with the database name if you used a different one.

   ```powershell
   npx wrangler d1 execute eraudio-history --remote --file history-schema.sql
   ```

   ```powershell
   npx wrangler d1 execute eraudio-history --remote --file pairing-schema.sql
   ```

   ```powershell
   npx wrangler deploy
   ```

6. In [ErAudio.json](../ErAudio.json), set `historySync.endpoint` to your
   deployed Worker origin. From the repository root, copy the public Google
   client ID from `wrangler.toml` to the app configuration:

   ```powershell
   .\Sync-GoogleClientId.ps1
   ```

   Publish the updated static app files. When the client ID changes, rerun
   this script, redeploy the Worker, and publish the app again. The script
   itself does not deploy anything. Leave both `historySync` settings blank
   for local-only history.
7. Test with two browser profiles using the same account. Play at least five
   seconds in the first, then check **TOP** and the heat map in the second.
   Test a different account to verify isolation. To test deletion propagation,
   use disposable test history only, never production listening history.

The client ID is public, but Cloudflare API tokens are secrets: never commit
them. The browser must use the authenticated Worker rather than access D1
directly. See the [development guide](../docs/development.md#automate-worker-deployments-with-github-actions)
for automated Worker deployment and local sync tests. The GitHub Actions
deployment does not create the database or apply the schema.
