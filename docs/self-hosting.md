# Self-Hosting on Cloudflare Workers

You can run Cubic locally in seconds or host your own private instance at **`https://cubic.yourdomain.com`** on Cloudflare Workers (the free tier is plenty for small teams) with **zero secrets committed to Git**.

Because all issue data flows directly from your browser to `https://api.github.com`, the Cloudflare Worker only handles the GitHub OAuth handshake and encrypted session refresh cookie.

## Step 1: Create a Private Organization GitHub App

For team self-hosting, register the GitHub App under your **GitHub Organization** (not a personal account) and mark it private (**Only on this account**). That restricts **where the app can be installed** to your organization's selected repositories — and because every GitHub API request uses the signed-in user's token, GitHub enforces your organization's repository permissions, SAML SSO, and IP allowlists.

1. Go to **GitHub → Your Organization → Settings → Developer settings → GitHub Apps → New GitHub App** *(for a solo personal instance, use your personal Settings → Developer settings instead)*.
2. Fill in the URLs for your subdomain:
   - **GitHub App name:** e.g. `acme-cubic` *(note the resulting URL slug, `github.com/apps/<your-app-slug>`)*
   - **Homepage URL:** `https://cubic.yourdomain.com`
   - **Callback URL:** `https://cubic.yourdomain.com/api/auth/callback`
   - Keep **Expire user authorization tokens** enabled.
   - Disable **Webhook → Active** (Cubic uses zero-cost client-side ETag polling and needs no webhooks).
   - Under **Where can this GitHub App be installed?**, select **Only on this account** *(private app — restricts app installation strictly to your organization)*.
3. Grant these permissions:
   - **Repository permissions:**
     - **Issues:** Read and write *(required)*
     - **Metadata:** Read-only *(required)*
     - **Pull requests:** Read-only *(recommended — shows linked PR badges and Pull Requests view)*
     - **Discussions:** Read-only *(optional — enables [Cubic Reports](/reports/); choose Read & write if you want to create/edit/comment on reports inside Cubic)*
     - **Contents:** *Not required* — however, if your team hosts private report data repositories (e.g. `your-org/eval-results`) and wants **zero-click, token-free team sharing** of [Cubic Reports](/reports/) (or if you enable [OAuth-only mode](#oauth-only-mode-disable-personal-access-tokens) below), enable **Contents: Read-only** on your self-hosted GitHub App and install it only on the repositories your team needs. Cubic automatically uses each signed-in user's OAuth session and auto-approves same-org private repo reads — no per-user PATs and no repeated approval prompts after sign-out.
   - **Organization permissions:**
     - **Projects:** Read and write *(recommended — enables GitHub Projects v2)*
     - **Issue fields:** Read and write *(optional — enables native Priority, Effort, Start/Target dates)*
4. Create the app, then generate a **Client secret** and note both your **Client ID** and **Client secret**.
5. Install the app on your organization via **Install App** in the left sidebar and choose **Only select repositories** (or all repositories in your org).

::: info Repository permissions vs. app sign-in gating
- **What the private org GitHub App enforces:** Every API call from Cubic uses the signed-in user's GitHub App token, and GitHub intersects **user permissions ∩ app installation permissions**. Non-members and unauthorized users can never read or modify your organization's private repositories.
- **What it does not enforce on its own:** Selecting **Only on this account** restricts *installation*, not who can open your hosted URL — Cubic's Worker `/api/auth/callback` does not check organization membership itself, and PAT sign-in stays enabled unless you enable [`DISABLE_PAT=true`](#oauth-only-mode-disable-personal-access-tokens). If you want strict members-only gating on the hosted UI or sign-in flow itself, put an access gateway (such as Cloudflare Access, with `*.workers.dev` disabled) in front of your custom domain or add an explicit org-membership check in the Worker.
:::

## Step 2: Deploy & Pin to a Release Tag

Cloudflare Workers Builds tracks Git **branches** rather than Git tags directly. Pick whichever workflow fits your team best to stay on tested releases instead of tracking `main`:

::: code-group

```bash [Option A: Fork + release branch (Recommended)]
git clone https://github.com/<your-org>/cubic-issues.git
cd cubic-issues
git remote add upstream https://github.com/mikaeltellhed/cubic-issues.git
git fetch upstream --tags
git checkout -b release v0.4.0
git push -u origin release
```

```bash [Option B: Direct CLI deploy (No fork)]
git clone --depth 1 --branch v0.4.0 https://github.com/mikaeltellhed/cubic-issues.git
cd cubic-issues
pnpm install
VITE_GITHUB_APP_SLUG=<your-github-app-slug> pnpm build
npx wrangler deploy --var GITHUB_CLIENT_ID:<your-github-app-client-id>
```

```yaml [Option C: GitHub Actions (workflow_dispatch)]
name: Deploy Cubic Release
on:
  workflow_dispatch:
    inputs:
      tag:
        description: 'Upstream release tag (e.g. v0.4.0)'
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

:::

For **Option A**, import your fork in **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**:
- **Production branch:** `release` *(so `main` never auto-deploys)*
- **Build command:** `pnpm build`
- **Deploy command:** `npx wrangler deploy --var GITHUB_CLIENT_ID:$GITHUB_CLIENT_ID`
- **Build variables:** `GITHUB_CLIENT_ID` and `VITE_GITHUB_APP_SLUG` *(ensures "Add organization on GitHub" links open your own app)*

::: tip Upgrading cleanly later
With Option A, upgrading to a future release tag (e.g. `v0.5.0`) is a conflict-free fast-forward:
```bash
git fetch upstream --tags && git checkout release && git merge --ff-only v0.5.0 && git push origin release
```
With Option B, re-run the CLI commands against the new tag — runtime secrets and custom domains remain intact.
:::

## Step 3: Add Runtime Secrets *(One-Time)*

In **Cloudflare Dashboard → Workers & Pages → `cubic-issues` → Settings → Variables and Secrets** (or via `npx wrangler secret put`), add these two encrypted secrets:

- `GITHUB_CLIENT_SECRET` — from your GitHub App settings
- `SESSION_SECRET` — a random 32-byte base64 key:
  ```bash
  openssl rand -base64 32
  ```

Secrets persist across all future deploys and tag upgrades.

## Step 4: Attach `cubic.yourdomain.com`

::: info Prerequisite
`yourdomain.com` must use Cloudflare DNS (Cloudflare's free plan works).
:::

1. Open **Cloudflare Dashboard → Workers & Pages → `cubic-issues` → Settings → Domains & Routes**.
2. Click **+ Add → Custom Domain**.
3. Enter **`cubic.yourdomain.com`** and click **Add domain**.
4. Cloudflare automatically creates the DNS record and provisions an SSL/TLS certificate (usually within 1–2 minutes) — no manual `CNAME` or Worker Route is needed.
5. Visit **`https://cubic.yourdomain.com`** and click **Continue with GitHub**.

Double-check that your GitHub App's **Callback URL** matches `https://cubic.yourdomain.com/api/auth/callback` exactly.

## OAuth-Only Mode (Disable Personal Access Tokens)

::: info Version requirement
`DISABLE_PAT` and `VITE_DISABLE_PAT` require **`main`** (or release **`v0.5.0+`** once tagged). Checking out `v0.4.0` from Step 2 does not include OAuth-only mode and will ignore these variables.
:::

By default, Cubic allows signing in with a Personal Access Token (PAT) and attaching per-repo Fine-Grained PATs for private [Cubic Reports](/reports/) data repositories. For self-hosted organization deployments where you want **GitHub App OAuth only** — with **no PATs accepted anywhere** (neither for sign-in nor for report data sources) — enable `DISABLE_PAT`:

::: code-group

```bash [Cloudflare Dashboard (Option A)]
# Build variables:
#   GITHUB_CLIENT_ID = <your-github-app-client-id>
#   VITE_GITHUB_APP_SLUG = <your-github-app-slug>
#   VITE_DISABLE_PAT = true
#
# Deploy command:
npx wrangler deploy --var GITHUB_CLIENT_ID:$GITHUB_CLIENT_ID --var DISABLE_PAT:true
```

```bash [Direct CLI deploy (Option B)]
VITE_GITHUB_APP_SLUG=<your-github-app-slug> VITE_DISABLE_PAT=true pnpm build
npx wrangler deploy \
  --var GITHUB_CLIENT_ID:<your-github-app-client-id> \
  --var DISABLE_PAT:true
```

```yaml [GitHub Actions (Option C)]
      - run: pnpm build
        env:
          VITE_GITHUB_APP_SLUG: ${{ vars.GITHUB_APP_SLUG }}
          VITE_DISABLE_PAT: 'true'
      - run: npx wrangler deploy --var GITHUB_CLIENT_ID:${{ vars.GITHUB_CLIENT_ID }} --var DISABLE_PAT:true
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

:::

When `DISABLE_PAT=true` (and/or `VITE_DISABLE_PAT=true`) is enabled:

- **No PAT sign-in:** The "Use token" option on the welcome screen, the PAT section in **Connect GitHub**, and the PAT form in **Settings → GitHub & Repos** are completely removed and rejected at the session layer.
- **No report data source PATs:** The **Report Data Source Tokens** panel in Settings and inline Fine-Grained PAT prompts inside [Cubic Reports](/reports/) are removed and rejected. Private data repositories are fetched exclusively with each signed-in user's GitHub App OAuth session.
- **Automatic cleanup:** Any stale PATs previously stored in a browser's local IndexedDB (`githubToken` or `reportDataTokens`) are ignored and purged automatically on load. Setting `DISABLE_PAT=true` on the Worker also disables the Worker Device Flow proxy server-side (`VITE_DISABLE_PAT=true` alone only compiles the frontend).

::: tip Private report data repos in OAuth-only mode
Because per-repo Fine-Grained PATs are disabled in this mode, make sure your private organization GitHub App has **`Contents: Read-only`** enabled and is installed on any private repositories referenced by your [Cubic Reports](/reports/). Team members with access to those repos will load data automatically via OAuth with zero token prompts.
:::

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
