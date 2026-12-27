# Self-Hosting

You can run Cubic locally in seconds or deploy your own private instance on **Cloudflare Workers** with zero secrets committed to Git.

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

## Deploy Your Own Instance on Cloudflare Workers

Cubic ships with a unified `wrangler.jsonc`, `worker/index.ts`, and `public/_headers`.

### 1. Create a GitHub App
1. Go to **GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Set the **Callback URL** to `https://<your-domain>/api/auth/callback`.
3. Keep **Expire user authorization tokens** enabled.
4. Grant repository/organization permissions:
   - **Issues:** Read and write
   - **Organization Projects:** Read and write
   - **Metadata:** Read-only
5. Note your **Client ID** and generate a **Client secret**.

### 2. Configure & Deploy
1. Update `vars.GITHUB_CLIENT_ID` in `wrangler.jsonc` with your GitHub App's Client ID (public, safe to commit).
2. In **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, connect your fork:
   - **Build command:** `pnpm build`
   - **Deploy command:** `npx wrangler deploy`
3. Add two encrypted runtime secrets under **Worker → Settings → Variables and Secrets**:
   - `GITHUB_CLIENT_SECRET` — your GitHub App client secret
   - `SESSION_SECRET` — a random 32-byte base64 key (`openssl rand -base64 32`)
4. Attach your custom domain under **Worker → Settings → Domains & Routes**.

## Deploying the Docs Site

This documentation site is built with VitePress from `/docs` and includes `wrangler.docs.jsonc` for Cloudflare Workers Static Assets:

- **Build command:** `pnpm docs:build`
- **Deploy command:** `npx wrangler deploy -c wrangler.docs.jsonc`
- **Custom domain:** `docs.<your-domain>`
