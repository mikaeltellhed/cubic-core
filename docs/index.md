---
layout: home

hero:
  name: Cubic
  text: Command center for AI-driven dev on GitHub
  tagline: Open-source, local-first mission control with zero server storage — uniting Issues, Pull Requests, Projects v2, and interactive SQLite Reports for humans and coding agents.
  image:
    light: /logo-light.svg
    dark: /logo-dark.svg
    alt: Cubic logo
  actions:
    - theme: brand
      text: Getting Started
      link: /getting-started
    - theme: alt
      text: Interactive Reports
      link: /reports/
    - theme: alt
      text: Launch Cubic ↗
      link: https://cubicissues.dev

features:
  - title: 0ms Local-First UX
    details: Issues, PRs, comments, sub-issues, milestones, labels, and Projects v2 are cached in IndexedDB for instant navigation, filtering, and search.
  - title: 100% Direct to GitHub
    details: Zero repository data is stored on Cubic servers. Every API call flows directly from your browser to api.github.com.
  - title: Native GitHub Parity
    details: First-class Issue Statuses, Issue Types, Issue Fields, Sub-issues, Projects v2, Pull Requests, Milestones, and shareable deep links.
  - title: Interactive Reports (v2)
    details: Turn GitHub Discussions into live SQLite-WASM + Observable Plot dashboards with reactive URL state, overlays, and CLI checks.
  - title: Smart 0-Cost Live Sync
    details: Conditional ETag (304) probes and 1-point GraphQL heartbeats surface teammate and agent updates without burning your GitHub quota.
  - title: Built for Coding Agents
    details: Native gh CLI workflow rules and compact /llms.txt + /llms-reports.txt specs keep humans and AI agents 100% aligned.
---

<div class="cubic-showcase">
  <div class="cubic-showcase-bar">
    <span class="cubic-showcase-dots" aria-hidden="true"><span></span><span></span><span></span></span>
    <span class="cubic-showcase-url">cubicissues.dev/all-issues</span>
    <span class="cubic-showcase-badge">Light &amp; Dark</span>
  </div>
  <img class="light-only" src="/images/cubic-light.png" alt="Cubic workspace in light mode showing grouped issues, nested sub-issue trees, priority icons, labels, and milestones" width="2880" height="1800" loading="eager" decoding="async" />
  <img class="dark-only" src="/images/cubic-dark.png" alt="Cubic workspace in dark mode showing grouped issues, nested sub-issue trees, priority icons, labels, and milestones" width="2880" height="1800" loading="eager" decoding="async" />
</div>

<div class="cubic-section-head">
  <h2>Explore the Docs</h2>
  <p>Jump straight to setup, native agent workflows, reports, or self-hosting.</p>
</div>

<div class="cubic-card-grid cols-2">
  <a class="cubic-card" href="/getting-started">
    <span class="cubic-card-eyebrow">Quickstart</span>
    <span class="cubic-card-title">Getting Started</span>
    <span class="cubic-card-desc">Connect via the GitHub App, a PAT, or public read-only repos and share deep links to issues, PRs, projects, and reports.</span>
  </a>
  <a class="cubic-card" href="/workflow-conventions">
    <span class="cubic-card-eyebrow">Humans &amp; Agents</span>
    <span class="cubic-card-title">Native GitHub Model &amp; Agents</span>
    <span class="cubic-card-desc">Zero custom label hacks. Use native Issue Statuses, Types, Fields, <code>gh</code> commands, and a drop-in <code>AGENTS.md</code> snippet.</span>
  </a>
  <a class="cubic-card" href="/reports/">
    <span class="cubic-card-eyebrow">Reports v2</span>
    <span class="cubic-card-title">Reports &amp; Interactive Dashboards</span>
    <span class="cubic-card-desc">Browser-executed SQLite (<code>sql.js</code>) + Observable Plot dashboards inside GitHub Discussions with reactive state, overlays, and CLI validation.</span>
  </a>
  <a class="cubic-card" href="/self-hosting">
    <span class="cubic-card-eyebrow">Operations</span>
    <span class="cubic-card-title">Self-Hosting on Cloudflare Workers</span>
    <span class="cubic-card-desc">Run your own private instance pinned to a release tag with zero secrets in Git and optional zero-click team report sharing.</span>
  </a>
</div>
