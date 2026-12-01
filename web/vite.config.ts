import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";

/** The Content-Security-Policy in index.html is for production; in dev it would block Vite's live-reload socket. */
const devWithoutCsp = (): Plugin => ({
  name: "dev-without-csp",
  apply: "serve",
  transformIndexHtml: (html) => html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, ""),
});

// Served from https://imthegoodboy.github.io/snapfill/ in production.
export default defineConfig({
  base: "/snapfill/",
  plugins: [react(), devWithoutCsp()],
  server: {
    // deployments/testnet.json lives one level up, next to the contracts.
    fs: { allow: [".."] },
  },
  build: {
    target: "es2022",
    sourcemap: true,
    // viem is most of the bundle and changes far less often than the app: give it its own cacheable chunk.
    rolldownOptions: {
      output: {
        advancedChunks: { groups: [{ name: "viem", test: /node_modules[\/](viem|ox|abitype|@noble|@scure)/ }] },
      },
    },
    chunkSizeWarningLimit: 700,
  },
  test: {
    environment: "node",
  },
});
