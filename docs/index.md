---
layout: home

hero:
  name: Cubic
  text: Local-first speed for GitHub Issues
  tagline: Open-source, zero-server-storage issue tracker that syncs directly between your browser and GitHub.
  image:
    light: /logo-light.svg
    dark: /logo-dark.svg
    alt: Cubic logo
  actions:
    - theme: brand
      text: Getting Started
      link: /getting-started
    - theme: alt
      text: Workflows & Coding Agents
      link: /workflow-conventions
    - theme: alt
      text: Launch Cubic ↗
      link: https://cubicissues.dev

features:
  - title: 0ms Local-First UX
    details: Issues, comments, sub-issues, milestones, labels, and Projects v2 are cached in IndexedDB for instant navigation, filtering, and search.
  - title: 100% Direct to GitHub
    details: Zero repository data is stored on Cubic servers. Every API call flows directly from your browser to api.github.com.
  - title: Native GitHub Parity
    details: Full support for GitHub Sub-issues, GitHub Projects v2, Milestones, Labels, Reactions, Markdown task lists, and shareable URLs.
  - title: Smart 0-Cost Live Sync
    details: Conditional ETag (304) polling and 1-point GraphQL heartbeats surface teammate and agent updates without burning your GitHub quota.
---
