import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'Cubic',
  description:
    'Documentation for Cubic — open-source, local-first command center for AI-driven development on GitHub.',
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
        content: 'Open-source, local-first command center for AI-driven development on GitHub.',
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
      {
        text: 'Guide',
        link: '/getting-started',
        activeMatch: '^/(getting-started|workflow-conventions|organization|keyboard-shortcuts)',
      },
      {
        text: 'Reports',
        link: '/reports/',
        activeMatch: '^/reports',
      },
      {
        text: 'Agents',
        link: '/workflow-conventions',
      },
      {
        text: 'Self-Hosting',
        link: '/self-hosting',
        activeMatch: '^/(live-sync|security-and-privacy|self-hosting)',
      },
      {
        text: 'Open Cubic',
        link: 'https://cubicissues.dev',
      },
    ],

    sidebar: [
      {
        text: 'Guide',
        collapsed: false,
        items: [
          { text: 'Getting Started', link: '/getting-started' },
          { text: 'Native GitHub Model & Agents', link: '/workflow-conventions' },
          { text: 'Projects, Milestones & PRs', link: '/organization' },
        ],
      },
      {
        text: 'Reports & Dashboards',
        collapsed: false,
        items: [
          { text: 'Overview', link: '/reports/' },
          { text: 'Data Sources & SQL', link: '/reports/data-and-sql' },
          { text: 'Interactive Reports (v2)', link: '/reports/interactive' },
          { text: 'Components & Catalog', link: '/reports/components' },
          { text: 'CLI, Sync & Recipes', link: '/reports/cli-and-recipes' },
        ],
      },
      {
        text: 'Operations',
        collapsed: false,
        items: [
          { text: 'Live Sync & Rate Limits', link: '/live-sync' },
          { text: 'Security & Privacy', link: '/security-and-privacy' },
          { text: 'Self-Hosting', link: '/self-hosting' },
        ],
      },
      {
        text: 'Reference',
        collapsed: false,
        items: [
          { text: 'Keyboard Shortcuts', link: '/keyboard-shortcuts' },
          { text: 'llms.txt (Core Model)', link: 'https://docs.cubicissues.dev/llms.txt' },
          { text: 'llms-reports.txt (Reports v2)', link: 'https://docs.cubicissues.dev/llms-reports.txt' },
        ],
      },
    ],

    search: {
      provider: 'local',
      options: {
        detailedView: true,
      },
    },

    outline: {
      level: [2, 3],
      label: 'On this page',
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/mikaeltellhed/cubic-issues' }],

    editLink: {
      pattern: 'https://github.com/mikaeltellhed/cubic-issues/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },

    lastUpdated: {
      text: 'Updated',
    },

    docFooter: {
      prev: 'Previous',
      next: 'Next',
    },

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Cubic — Open-source, local-first command center for GitHub',
    },
  },
});
