import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {viteSingleFile} from 'vite-plugin-singlefile';

export default defineConfig(() => {
  return {
    // viteSingleFile inlines every JS/CSS asset into dist/index.html so the
    // result can be served by Google Apps Script from a single HtmlService file.
    // Without it, dist/index.html references /assets/* by absolute path and
    // renders blank under GAS.
    plugins: [react(), tailwindcss(), viteSingleFile()],
    // the read cache's version key (src/services/readCache.ts): a new build never reads an old build's cached replies
    define: { __STUDYFLOW_BUILD__: JSON.stringify(Date.now().toString(36)) },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during automated edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during automated edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:3000',
          changeOrigin: true,
        },
      },
    },
  };
});
