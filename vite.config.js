import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: false,
      workbox: {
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
