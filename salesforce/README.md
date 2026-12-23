# Salesforce issue tracker

[Back to ErAudio](../README.md)

## Current status

The unlinked `/salesforce/` page is a Salesforce portfolio demonstration, separate from ErAudio's listening-history service. **GitHub is the source of truth**. The Salesforce issue mirror is refreshed manually while automatic synchronization is disabled; create or edit issues on GitHub until it is configured. Issue titles, descriptions, open/closed state, labels, links, and timestamps can be mirrored. Issues are public, so do not put private information in them.

## When synchronization is configured

When synchronization is configured, changes from GitHub are queued; the Worker checks the queue every minute in batches of up to ten, and failed deliveries retry with backoff. Salesforce edits show Pending, Synced, Error, or Conflict; stale Salesforce edits are rejected rather than overwriting newer GitHub changes. Reload the issue after a conflict and reconcile it against GitHub before saving again. Issues can be closed or reopened, but not deleted from Salesforce. Salesforce developer orgs have usage and inactivity limits, so they are not a permanent backup.

## Access and configuration

The page uses OAuth authorization code with PKCE for Salesforce sign-in and keeps the access token in browser memory until sign-out or page reload. GitHub credentials stay server-side in the Cloudflare Worker. The Salesforce source metadata is in [`force-app/`](./force-app/); the Worker and Salesforce configuration, secrets, webhook, and retry details are in the [issue sync setup guide](../cloudflare/issue-sync.md). That guide must be completed before live synchronization works.

Public reads use the Salesforce Site's guest user and a GET-only Apex REST endpoint. The guest's `ErAudio Public Read` permission set grants read access only to the issue object and selected fields, while the guest sharing rule exposes Open and Closed issues. Assign that permission set to the Site guest after creating the Site; do not grant it write access. The Site URL in [`site/assets/salesforce.js`](../site/assets/salesforce.js) and its origin in the tracker page's content security policy must match the Salesforce Site domain.

## Local development and tests

For local development, [build the site](../docs/development.md#build-and-preview-the-unified-site) and serve `dist/` at `http://localhost:8765`; Salesforce must also allow that origin and callback. Run the focused browser tests with `node --test tests/salesforce-browser.test.mjs` after building.
