import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/')) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'vendor-react';
            if (/\/node_modules\/(dexie|dexie-react-hooks)\//.test(id)) return 'vendor-dexie';
            if (/\/node_modules\/marked\//.test(id)) return 'vendor-markdown';
            if (/\/node_modules\/lucide-react\//.test(id)) return 'vendor-icons';
            if (/\/node_modules\/@tanstack\//.test(id)) return 'vendor-virtual';
            if (/\/node_modules\/(@observablehq\/plot|d3|d3-.*|htl|isoformat)\//.test(id)) return 'vendor-plot';
            if (/\/node_modules\/sql\.js\//.test(id)) return 'vendor-sql';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      // Secret-free CORS proxy for GitHub OAuth Device Flow during local dev
      '/api/github-device/code': {
        target: 'https://github.com',
        changeOrigin: true,
        rewrite: () => '/login/device/code',
      },
      '/api/github-device/token': {
        target: 'https://github.com',
        changeOrigin: true,
        rewrite: () => '/login/oauth/access_token',
      },
    },
  },
});
