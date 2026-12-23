# Development and site operations

[Back to ErAudio](../README.md)

## 🖥️ Run Locally

This is a static HTML/CSS/JavaScript project. No build step, dependencies, database, or backend server are required.

### Option 1: Open the file directly

Open `index.html` in a modern browser, for example by double-clicking it in File Explorer. The URL will start with `file://`. The player interface and YouTube URL/ID parsing work locally; if the browser blocks local storage, saved preferences last only for the current page session.

### Option 2: Use a local HTTP server

From PowerShell, change to the project folder and start Python's built-in static server:

```powershell
cd C:\path\to\eraudio
py -m http.server 8000
```

Then open <http://localhost:8000> in your browser. If the `py` command is unavailable but Node.js is installed, use:

```powershell
npx serve .
```

Open the local URL printed by `serve`. Press `Ctrl+C` in the terminal to stop either server.

---

## Security scanning

GitHub CodeQL scans the default branch and pull requests, and Dependabot alerts and security updates are enabled. The Dependabot configuration also checks GitHub Actions for version updates weekly; npm and Cargo version-only update pull requests are disabled.

## Privacy and website hosting

Read the [ErAudio Privacy Policy](https://ericangleton.com/privacy.html). The source is [`privacy.html`](../privacy.html), and the player links to it from its footer.

Squarespace holds the `ericangleton.com` registration and DNS; GitHub Pages hosts the site. The homepage currently redirects to ErAudio at `/eraudio/`, and the blog is at `/blog/`. Squarespace's apex A records point to GitHub Pages. Preserve email-related DNS records if making future web-hosting changes.

Blog and tracker pages use canonical URLs derived from `site/_data/site.json`. The homepage canonicalizes to `/eraudio/`, both privacy-policy paths canonicalize to `/privacy.html`, and the visualizer previews identify their own URLs as canonical.

The HTML pages include a limited Content Security Policy that blocks base URL changes and embedded objects. It does not restrict scripts or prevent framing. GitHub Pages does not support custom response headers; HSTS and framing protection require a hosting service or proxy that can set HTTP headers.

### Build and preview the unified site

The Eleventy build creates the homepage redirect, blog index, and article pages in `dist/`, then copies the existing ErAudio app into `dist/eraudio/`. The original app files remain at the repository root, the visualizer remains in its own `visualizer/` directory, and BPM detection remains in its own `bpm/` directory.

Use Node.js 24, as in the site build workflow.

```powershell
npm ci
npm run site:build
py -m http.server 8000 --directory dist
```

Open <http://localhost:8000> to preview the site. Check the homepage, `/blog/`, `/privacy.html`, and `/eraudio/`. The privacy policy is also copied under `/eraudio/` so the app's relative policy link continues to work.

To preview blog changes in VS Code's integrated browser with automatic rebuilds, run:

```powershell
npm run site:build
npx eleventy --serve
```

The build clears and recreates `dist/`. Keep the server running, then open <http://localhost:8080/blog/> in the integrated browser; use **Browser: Open Integrated Browser** in the Command Palette if needed. Changes to blog templates and styles rebuild and refresh the preview. The ErAudio app is copied during the initial build, so rerun the build to pick up app changes.

Write posts as Markdown files in [`site/posts/`](../site/posts/), with front matter such as:

```yaml
---
title: A post title
date: 2026-06-02
description: A short summary for the blog index.
---
```

Add `draft: true` to keep a post out of the generated site and blog lists.
To publish it, remove that line (or change it to `draft: false`) and set the
date to its publication date. Add `pinned: true` to place a published post
above the other posts on the blog index; pinned posts are ordered by date.
Drafts remain part of the repository, so do not put secrets in them.

Posts can offer weighted roadmap voting on linked ErAudio GitHub issues. See
[Blog issue voting](../cloudflare/README.md#blog-issue-voting) for how it
works and how to manage votable issues, view and audit votes, and maintain
the GitHub sign-in credentials.

The blog uses a classic Graphene-inspired layout.

GitHub Pages is static hosting, so it does not provide built-in comments or sign-in. No comments are enabled yet; a service such as Giscus could add comments later, with GitHub Discussions and a GitHub account required for readers.

The **Build and publish website** workflow builds on pushes and pull requests to `main`. When the repository Actions variable `PUBLISH_SITE` is `true`, pushes to `main` and manual workflow runs publish the site. This deploys to the repository's single live GitHub Pages site; it is not a separate staging environment. Set the variable to `false` or remove it to pause publishing.

The **Live site smoke test** workflow checks the public site from GitHub's servers after each successful deployment and daily. It verifies the pages and app files, including the Salesforce tracker, load; HTTP redirects to HTTPS; `www` redirects to the apex; the TLS certificate is valid for at least 14 days; and the history Worker allows the site's origin. Run it manually from the Actions tab, or locally with `node scripts/smoke-test-live.mjs [origin]`.

For the Salesforce issue tracker, see the [Salesforce guide](../salesforce/README.md).

---

## History Worker deployment

### Enable sync on a deployment

The hosted app is configured for history sync. Shared-computer pairing additionally requires the database migration described in the [Cloudflare sync guide](../cloudflare/README.md#shared-computer-pairing-schema). To configure or replace a deployment, follow [Configure your own deployment](../cloudflare/README.md#configure-your-own-deployment), including its verification steps.

### Automate Worker deployments with GitHub Actions

The [Cloudflare sync guide](../cloudflare/README.md) explains the Worker and database used by this workflow.

1. Create a [Cloudflare deployment API token](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) using the **Edit Cloudflare Workers** template, scoped to the account that owns ErAudio's Worker. Copy that account's ID (not the D1 database ID).
2. In GitHub, go to **Settings → Secrets and variables → Actions** and add two repository secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Do not put the token in a config file or commit it.
3. In **Actions → Deploy Cloudflare History Worker**, choose **Run workflow** on `main` to deploy without changing a file. Subsequent pushes to `main` that change the Worker, its Wrangler config, or the workflow deploy automatically.

This workflow is separate from GitHub Pages. It deploys to the existing Worker and does not create the D1 database or apply its schema; follow the [database setup guide](../cloudflare/README.md#configure-your-own-deployment) separately for a new deployment.

To run the local API and sync tests without contacting Google or Cloudflare, use Node.js 24+ and run `node --test tests\history-sync.test.mjs` from the repository root.

To compare **TOP** in real Chromium and Firefox browsers, run `npm.cmd ci` and then `npx.cmd playwright install chromium firefox` from the repository root. Run the test with `npm.cmd run test:top`. It imports synthetic listens in each browser and compares the ranked segment and video rows after syncing through a local Worker and in-memory database. It does not use a real Google account, play YouTube videos, or touch deployed Cloudflare data.

## 🚀 Project Overview & Architecture

### How the pieces fit together

![Diagram: signed-in browsers sync listening history through Cloudflare. Blog voting is separate; the Salesforce issue mirror is refreshed manually. MotherDuck is an optional manual export.](../architecture-overview.svg)

In plain terms: each browser records your listening on its own. When you sign in with the same Google account, those browsers all read and write **one record** in ErAudio's backend, so TOP and HIST show the same picture everywhere. The backend also handles blog roadmap voting. The separate Salesforce issue tracker is refreshed manually from GitHub while automatic sync is disabled; neither service touches listening history. MotherDuck is not part of the backend at all: it is an optional, by-hand step where you EXPORT your history as a JSON file and load it in yourself to make charts, as the [blog post](https://ericangleton.com/blog/listening-history-with-motherduck/) did. The diagram is a plain SVG ([architecture-overview.svg](../architecture-overview.svg)), so it can be edited in any text or vector editor.

## 📁 Repository Structure

```
eraudio/
├── index.html        # HTML5 layout of ErAudio & Pitchfork UI
├── styles.css        # Retro ErAudio classic skin stylesheet
├── app.js            # Player, controls, and saved locations
├── history.js        # Local listening history (IndexedDB spans and heat maps)
├── assets/desktop/   # Master PNG and multi-size Windows ICO for the desktop app
├── docs/             # Player, history, YouTube setup, and development guides
├── screenshot-ui.png # Screenshot of the player UI
├── architecture-overview.svg # Plain-language diagram of history sync and the backend
└── README.md         # Project documentation & reference images
```
