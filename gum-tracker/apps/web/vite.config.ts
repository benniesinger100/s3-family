import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script', // external registerSW.js keeps the CSP free of inline scripts
      includeAssets: ['favicon-v2.svg', 'icons/apple-touch-icon-v2.png', 'icons/favicon-v2-32.png', 'fonts/*.woff2'],
      manifest: {
        id: '/',
        name: 'Gum Tracker',
        short_name: 'Gum',
        description: 'Log each piece of gum with one tap and watch the trend go down.',
        lang: 'en-CA',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        // The app's deep navy (from the icon), so the status bar and splash screen blend into the dark app.
        theme_color: '#06101F',
        background_color: '#06101F',
        icons: [
          // Versioned names: iOS and Android cache icons by URL. See scripts/gen-icons.mjs.
          { src: '/icons/icon-v2-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-v2-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/maskable-v2-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Cache the whole app shell (HTML, JS, CSS, fonts, icons) so it opens offline.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // Supabase API/Realtime traffic is never cached: offline writes go to the IndexedDB outbox instead.
        runtimeCaching: [],
      },
    }),
  ],
});
