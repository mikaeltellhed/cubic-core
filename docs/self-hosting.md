# Self-Hosting on Cloudflare Workers

You can run Cubic locally in seconds or host your own private instance at **`https://cubic.yourdomain.com`** on Cloudflare Workers (the free tier is plenty for small teams) with **zero secrets committed to Git**.

Because all issue data flows directly from your browser to `https://api.github.com`, the Cloudflare Worker only handles the GitHub OAuth handshake and encrypted session refresh cookie.

---

## Step 1: Create Your GitHub App

1. Go to **GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Fill in the URLs for your subdomain:
   - **GitHub App name:** e.g. `acme-cubic` *(note the resulting URL slug, `github.com/apps/<your-app-slug>`)*
   - **Homepage URL:** `https://cubic.yourdomain.com`
   - **Callback URL:** `https://cubic.yourdomain.com/api/auth/callback`
   - Keep **Expire user authorization tokens** enabled.
   - Disable **Webhook → Active** (Cubic uses zero-cost client-side ETag polling and needs no webhooks).
3. Grant these permissions:
   - **Repository permissions:**
     - **Issues:** Read and write *(required)*
     - **Metadata:** Read-only *(required)*
     - **Pull requests:** Read-only *(recommended — shows linked PR badges and Pull Requests view)*
     - **Discussions:** Read-only *(optional — enables [Cubic Reports](/reports); choose Read & write if you want to create/edit/comment on reports inside Cubic)*
     - **Contents:** *Not required* — however, if your team hosts private report data repositories (e.g. `your-org/eval-results`) and wants **zero-click, token-free team sharing** of [Cubic Reports](/reports), you can optionally enable **Contents: Read-only** on your self-hosted GitHub App (installed only on selected data repos). Cubic automatically uses each signed-in user's OAuth session and auto-approves same-org private repo reads — no per-user PATs and no repeated approval prompts after sign-out.
   - **Organization permissions:**
     - **Projects:** Read and write *(recommended — enables GitHub Projects v2)*
     - **Issue fields:** Read and write *(optional — enables native Priority, Effort, Start/Target dates)*
4. Create the app, then generate a **Client secret** and note both your **Client ID** and **Client secret**.
5. Install the app on your organization or repositories via **Install App** in the left sidebar.

---

## Step 2: Deploy & Pin to a Release Tag

Cloudflare Workers Builds tracks Git **branches** rather than Git tags directly. To stay on tested releases instead of tracking `main`, choose whichever workflow fits your team best:

### Option A — Fork + `release` Branch on Cloudflare Dashboard *(Recommended, Zero Merge Conflicts)*

Keep your fork completely unmodified so every upgrade is a clean fast-forward:

1. Fork [`mikaeltellhed/cubic-issues`](https://github.com/mikaeltellhed/cubic-issues).
2. Create a `release` branch pointing at a specific release tag (e.g. `v0.3.0`):
   ```bash
   git clone https://github.com/<your-org>/cubic-issues.git
   cd cubic-issues
   git remote add upstream https://github.com/mikaeltellhed/cubic-issues.git
   git fetch upstream --tags
   git checkout -b release v0.3.0
   git push -u origin release
   ```
3. In **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, select your fork:
   - **Production branch:** `release` *(so `main` never auto-deploys)*
   - **Build command:** `pnpm build`
   - **Deploy command:** `npx wrangler deploy --var GITHUB_CLIENT_ID:$GITHUB_CLIENT_ID`
4. Under **Build variables** (during setup or in **Settings → Build → Variables and secrets**), add:
   - `GITHUB_CLIENT_ID` = `<your-github-app-client-id>`
   - `VITE_GITHUB_APP_SLUG` = `<your-github-app-slug>` *(ensures "Add organization on GitHub" links open your own app)*

**Upgrading later to a new release (e.g. `v0.4.0`):**
```bash
git fetch upstream --tags
git checkout release
git merge --ff-only v0.4.0
git push origin release
```
Cloudflare immediately builds and deploys that exact release with zero merge conflicts.

### Option B — Deploy Directly from an Upstream Release Tag via CLI *(No Fork Needed)*

```bash
git clone --depth 1 --branch v0.3.0 https://github.com/mikaeltellhed/cubic-issues.git
cd cubic-issues
pnpm install
VITE_GITHUB_APP_SLUG=<your-github-app-slug> pnpm build
npx wrangler deploy --var GITHUB_CLIENT_ID:<your-github-app-client-id>
```

To upgrade later, re-run the same commands with the new release tag (your runtime secrets and custom domain stay intact).

### Option C — Manual Tag Deploy via GitHub Actions

If you want one-click release upgrades without running Wrangler locally, add `.github/workflows/deploy.yml` in a small ops repo (or your fork) with `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `GITHUB_CLIENT_ID` stored in GitHub Actions secrets/variables:

```yaml
name: Deploy Cubic Release
on:
  workflow_dispatch:
    inputs:
      tag:
        description: 'Upstream release tag (e.g. v0.3.0)'
        required: true
        type: string

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          repository: mikaeltellhed/cubic-issues
          ref: ${{ inputs.tag }}
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm build
        env:
          VITE_GITHUB_APP_SLUG: ${{ vars.GITHUB_APP_SLUG }}
      - run: npx wrangler deploy --var GITHUB_CLIENT_ID:${{ vars.GITHUB_CLIENT_ID }}
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

---

## Step 3: Add Runtime Secrets *(One-Time)*

In **Cloudflare Dashboard → Workers & Pages → `cubic-issues` → Settings → Variables and Secrets** (or via `npx wrangler secret put`), add these two encrypted secrets:

- `GITHUB_CLIENT_SECRET` — from your GitHub App settings
- `SESSION_SECRET` — a random 32-byte base64 key:
  ```bash
  openssl rand -base64 32
  ```

Secrets persist across all future deploys and tag upgrades.

---

## Step 4: Attach `cubic.yourdomain.com`

> **Prerequisite:** `yourdomain.com` must use Cloudflare DNS (Cloudflare's free plan works).

1. Open **Cloudflare Dashboard → Workers & Pages → `cubic-issues` → Settings → Domains & Routes**.
2. Click **+ Add → Custom Domain**.
3. Enter **`cubic.yourdomain.com`** and click **Add domain**.
4. Cloudflare automatically creates the DNS record and provisions an SSL/TLS certificate (usually ready within 1–2 minutes) — no manual `CNAME` or Worker Route is needed.
5. Visit **`https://cubic.yourdomain.com`** and click **Sign in with GitHub**.

Double-check that your GitHub App's **Callback URL** matches `https://cubic.yourdomain.com/api/auth/callback` exactly.

---

## Run Locally

```bash
git clone https://github.com/mikaeltellhed/cubic-issues.git
cd cubic-issues
pnpm install
pnpm dev
```

During local development, no secrets are required. You can connect using:
- A GitHub Personal Access Token (PAT) stored locally in your browser
- Any public `owner/repo` (read-only)
- An optional development GitHub App with Device Flow enabled (`VITE_GITHUB_CLIENT_ID`)

## Deploying the Docs Site

This documentation site is built with VitePress from `/docs` and includes `wrangler.docs.jsonc` for Cloudflare Workers Static Assets:

- **Build command:** `pnpm docs:build`
- **Deploy command:** `npx wrangler deploy -c wrangler.docs.jsonc`
- **Custom domain:** `docs.yourdomain.com`
