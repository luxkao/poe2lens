import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// Configurable for GitHub Pages via VITE_BASE_PATH
// e.g. VITE_BASE_PATH="/poe2companion/" npm run build
const base = process.env.VITE_BASE_PATH ?? './';

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.svg',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-512.png',
        'icons/apple-touch-icon.png',
      ],
      manifest: {
        name: 'PoE 2 Console Companion',
        short_name: 'PoE2 Companion',
        description:
          'Mobile-first Path of Exile 2 companion for console players: zero-click Lens scanner, multi-language → English glossary, Crafting Helper, Market Watchlist, and Build Upgrade Planner.',
        theme_color: '#0B0B0D',
        background_color: '#0B0B0D',
        display: 'standalone',
        orientation: 'portrait',
        lang: 'en',
        start_url: './',
        scope: './',
        categories: ['games', 'utilities'],
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        runtimeCaching: [
          {
            urlPattern: /\/data\/(meta|dictionary-pt-en|crafting-mods|profit-blueprints)\.json$/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'poe2-gamedata-cache',
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 14,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /\/data\/locales\/.*\.json$/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'poe2-locales-cache',
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 12,
                maxAgeSeconds: 60 * 60 * 24 * 14,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /\/data\/(economy|profit-prices)\/.*\.json$/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'poe2-economy-cache',
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 60 * 60 * 24 * 3,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/web\.poecdn\.com\/gen\/image\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'poe2-official-icons-cache',
              expiration: {
                maxEntries: 400,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/(cdn\.jsdelivr\.net|tessdata\.projectnaptha\.com)\/.*(tesseract|traineddata|\.wasm|\.js\.gz).*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'poe2-ocr-assets-cache',
              expiration: {
                maxEntries: 24,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'lucide-react'],
          search: ['fuse.js', 'idb'],
          ocr: ['tesseract.js'],
        },
      },
    },
  },
});
