# GitHub and Salesforce issue synchronization

GitHub is the canonical issue store. The existing Salesforce tracker is a
public mirror. Until live synchronization is configured, refresh Salesforce
manually and make issue changes in GitHub. Once enabled, GitHub changes are
copied into Salesforce, and authorized Salesforce edits to title, description,
or open/closed state are sent back to GitHub. Labels remain GitHub-managed.
The tracker cannot delete issues; close or reopen them instead.

The Cloudflare Worker validates signed GitHub webhooks and queues them in the
existing D1 database. A once-a-minute Cron Trigger checks up to ten queued
changes per run and applies them to Salesforce; failed deliveries retry with
increasing delays. Larger bursts may take longer to drain. Salesforce edits
use a Salesforce trigger and Queueable Apex callout to the Worker. The Worker
checks the issue's last GitHub update time before applying an edit and marks
stale changes as conflicts. This is optimistic conflict detection: a GitHub
edit that lands in the very small interval between the check and GitHub's
update may still race, but subsequent webhook processing reads the latest
GitHub version and converges the Salesforce mirror to it.

## Required configuration

Live sync remains disabled until all credentials and the migration below are
configured. Never commit or send any of these secrets in chat.

### 1. Deploy Salesforce metadata

If `sf` is not recognized, install Salesforce CLI and restart the terminal:

```powershell
npm install --global @salesforce/cli
sf --version
```

See Salesforce's [CLI installation guide](https://developer.salesforce.com/docs/platform/sfdx-setup/guide/sfdx-setup-install-cli.html)
for other installation options.

From the `salesforce` directory, if you have not already authenticated the org,
sign in and give it the local alias `eraudio`:

```powershell
sf org login web --alias eraudio --instance-url https://login.salesforce.com
```

The login command opens Salesforce and saves the org locally under that alias;
it does not create an org. For a sandbox, use
`https://test.salesforce.com` as the login URL. If you already authenticated,
check the saved alias with `sf org list` and substitute it below.

Deploy the source and run the focused test:

```powershell
sf project deploy start --source-dir force-app --target-org eraudio
sf apex run test --tests ErAudioIssueSyncJobTest --target-org eraudio --result-format human --wait 10
```

The deployment adds sync status fields, a trigger, Queueable Apex, a sync
permission set, and tests. Create a dedicated Salesforce integration user and
assign it the **ErAudio Issue Sync** permission set. Do not use the public
guest user or a personal administrator account for the Worker integration.

For Salesforce users who should edit issues, assign the **ErAudio Issue
Tracker** permission set and add them to the **ErAudio Issue Editors** public
group in Setup. The group grants edit access to issue records without granting
delete access; group membership must be managed in the org after deployment.

Create an External Client App for the integration user with OAuth client
credentials enabled, the `api` scope, and the integration user as its
pre-authorized run-as user. Copy its client ID and client secret into Worker
secrets in step 3. Use the org's My Domain URL as `SF_INSTANCE_URL` and the
appropriate Salesforce login URL as `SF_LOGIN_URL` (`https://login.salesforce.com`
for production orgs or `https://test.salesforce.com` for sandboxes).

### 2. Configure Salesforce's callout

In Salesforce Setup, create a Named Credential:

- **Name:** `ErAudio_GitHub_Sync`
- **URL:** `https://eraudio-history.angleton.workers.dev`
- **Authentication:** No Authentication
- **Custom header:** `X-ErAudio-Sync-Token` with the same random secret used
  for the Worker secret `SF_TO_WORKER_TOKEN`

Keep the header value secret. Salesforce attaches it to the server-side Apex
callout; the browser never receives it.

### 3. Create and configure a GitHub App

Create a GitHub App installed only on `angleton/ErAudio`, with **Issues:
Read and write** repository permission and the **issues** webhook event. Set
its webhook URL to:

```text
https://eraudio-history.angleton.workers.dev/github-webhook
```

Generate a webhook secret and a private key. Record the App ID, installation
ID, private key, and webhook secret. Keep the private key and webhook secret
private.

### 4. Add Cloudflare Worker secrets

From the `cloudflare` directory, use `npx wrangler secret put <NAME>` for each
setting below and enter the value when prompted:

- `GITHUB_APP_ID`
- `GITHUB_INSTALLATION_ID`
- `GITHUB_PRIVATE_KEY`
- `GITHUB_WEBHOOK_SECRET`
- `SF_LOGIN_URL`
- `SF_INSTANCE_URL`
- `SF_CLIENT_ID`
- `SF_CLIENT_SECRET`
- `SF_TO_WORKER_TOKEN`

`SF_TO_WORKER_TOKEN` must exactly match the Salesforce Named Credential header
value. The GitHub webhook secret must match the GitHub App configuration.
These settings are Worker secrets, not repository files or GitHub Pages
variables.

### 5. Apply the D1 migration and deploy

The existing Worker already has the `HISTORY_DB` binding required by issue
sync. Apply the issue tables **once** to that existing database; do not rerun
the migration:

```powershell
npx wrangler d1 execute eraudio-history --remote --file issue-sync-schema.sql
npx wrangler deploy
```

Deployment adds the once-a-minute Cron Trigger and both integration routes.
The deployment workflow also runs when the Worker code, migration, or Wrangler
configuration changes. The Worker stays disabled while `ISSUE_SYNC_ENABLED` is
unset. After the migration and all integration credentials are in place, run
`npx wrangler secret put ISSUE_SYNC_ENABLED` and enter `true`; the endpoints
and Cron Trigger will then activate. Do not enable it before the D1 migration
has completed. Deploy Salesforce metadata and configure all secrets before
enabling the GitHub webhook.

## Verify and operate

1. Use **Recent Deliveries** in the GitHub App settings to send a test
   `issues` event. Confirm it receives `202`, then check the Salesforce issue
   tracker after the next Worker Cron run.
2. Edit an issue's title or description in GitHub and verify Salesforce
   updates. Then edit it in Salesforce and verify the corresponding GitHub
   issue changes and the Salesforce sync status becomes **Synced**.
3. Change the same issue on GitHub while a Salesforce edit is pending. A
   stale Salesforce edit should become **Conflict**; reload the tracker,
   compare with GitHub, and save the intended result.
4. If a Salesforce edit shows **Error**, fix the integration problem and
   save the issue again to retry. GitHub-originated deliveries retry
   automatically; inspect `issue_sync_deliveries` in D1 if one remains
   pending.

All tracker issues are public in both systems. Do not store private data in
issue titles, descriptions, or labels. Salesforce developer orgs have usage
and inactivity limits and are not a permanent issue backup.
