import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),

    VitePWA({
      registerType: "prompt",

      includeAssets: [],

      manifest: {
        id: "/",
        name: "PYPA — Previous-Year Paper Attempts",
        short_name: "PYPA",
        description:
          "Practise previous-year papers in a real exam interface, offline, with your own papers and analytics.",

        theme_color: "#0a7d6a",
        background_color: "#FFFFFF",

        display: "standalone",
        start_url: "/",
        scope: "/",

        icons: [
          {
            src: "/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/maskable-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },

      workbox: {
        globPatterns: [
          "**/*.{js,css,html,ico,png,svg,webp,woff2}",
        ],

        cleanupOutdatedCaches: true,
        clientsClaim: true,
        // The app shows an "Update now" toast and activates the new worker on request; a worker
        // that skipped waiting on its own would swap code under a running exam.
        skipWaiting: false,
        // Never answer API calls with the app shell.
        navigateFallbackDenylist: [/^\/api\//],

        // Prevent large application bundles from being excluded.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },

      devOptions: {
        enabled: false,
      },
    }),
  ],
});