import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';

// Shown in Settings, so it is easy to see which version a phone runs.
function appVersion() {
  const sha = process.env.APP_VERSION || process.env.WORKERS_CI_COMMIT_SHA;
  if (sha) return sha.slice(0, 7);
  try { return execSync('git rev-parse --short=7 HEAD').toString().trim(); } catch { return 'unknown'; }
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false, // src/lib/appUpdate.js registers it
      manifest: false,
      workbox: {
        // a new version takes over at once instead of waiting for every tab to close
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/.*\.supabase\.co\/.*/i,
            handler: 'NetworkFirst',
            // On a weak connection (e.g. inside a shop) fall back to the last
            // answer after 5 s instead of hanging. Only GET requests are cached;
            // uploads and saves always go to the network.
            options: { networkTimeoutSeconds: 5 },
          },
        ],
      },
    }),
  ],
});
