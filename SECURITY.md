# Security Policy

## Supported Versions

Security fixes are applied to the `main` branch and automatically deployed to [cubicissues.dev](https://cubicissues.dev).

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub's **Security → Advisories → Report a vulnerability** page:

- https://github.com/mikaeltellhed/cubic-issues/security/advisories/new

Please include:
- A clear description of the vulnerability and potential impact
- Step-by-step reproduction instructions or a minimal proof of concept
- Affected file(s) or endpoint(s), if known

We will acknowledge receipt promptly and work with you on a fix and coordinated disclosure.

## Security Architecture Summary

- **Zero repository data on our servers:** All GitHub Issues API requests go directly from the user's browser to `https://api.github.com`.
- **Auth Broker Worker ([worker/index.ts](worker/index.ts)):** Handles only OAuth login (CSRF `state` + S256 PKCE) and silent refresh via AES-256-GCM encrypted `HttpOnly; Secure; SameSite=Lax` cookies (`Path=/api/auth`).
- **In-memory OAuth tokens & logout isolation:** OAuth access tokens live strictly in JavaScript memory (never written to `localStorage` or `IndexedDB`), and signing out wipes all cached local workspace data across open tabs.
- **Strict CSP & Markdown sanitization:** [public/_headers](public/_headers) locks scripts to `'self'`, framing to `'none'`, images to GitHub hosts, and connections to `'self'` + `https://api.github.com`. Untrusted issue Markdown escapes raw HTML and runs through a strict sanitizer.
