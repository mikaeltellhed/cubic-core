import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'Cubic',
  description: 'Documentation for Cubic — local-first, high-speed issue tracker built directly on top of GitHub Issues.',
  lang: 'en-US',
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ['examples/**'],

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
    ['meta', { name: 'theme-color', content: '#5e6ad2' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'Cubic Docs' }],
    ['meta', { property: 'og:title', content: 'Cubic Documentation' }],
    [
      'meta',
      {
        property: 'og:description',
        content: 'Local-first, high-speed issue tracker built directly on top of GitHub Issues.',
      },
    ],
    ['meta', { property: 'og:image', content: 'https://docs.cubicissues.dev/og-image.png' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],

  themeConfig: {
    logo: {
      light: '/logo-light.svg',
      dark: '/logo-dark.svg',
      alt: 'Cubic logo',
    },

    nav: [
      { text: 'Guide', link: '/getting-started' },
      { text: 'Workflows & Agents', link: '/workflow-conventions' },
      { text: 'Self-Hosting', link: '/self-hosting' },
      { text: 'Open Cubic ↗', link: 'https://cubicissues.dev' },
    ],

    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'Getting Started', link: '/getting-started' },
          { text: 'Workflow Statuses & Agents', link: '/workflow-conventions' },
          { text: 'Projects, Milestones & Sub-issues', link: '/organization' },
          { text: 'Reports & Dashboards', link: '/reports' },
        ],
      },
      {
        text: 'Architecture & Operations',
        items: [
          { text: 'Live Sync & Rate Limits', link: '/live-sync' },
          { text: 'Security & Privacy', link: '/security-and-privacy' },
          { text: 'Self-Hosting', link: '/self-hosting' },
        ],
      },
      {
        text: 'Reference',
        items: [{ text: 'Keyboard Shortcuts', link: '/keyboard-shortcuts' }],
      },
    ],

    search: {
      provider: 'local',
    },

    outline: {
      level: [2, 3],
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/mikaeltellhed/cubic-issues' }],

    editLink: {
      pattern: 'https://github.com/mikaeltellhed/cubic-issues/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Cubic — Open-source GitHub Issues client',
    },
  },
});
