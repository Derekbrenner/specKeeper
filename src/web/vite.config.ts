/**
 * Builds the workspace's web app to dist/web, which `speckeeper serve` serves.
 * In development (`npm run dev:web`) pages come from Vite with hot reload and
 * `/api` is proxied to a running `npm run dev:server`.
 */
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const api = `http://127.0.0.1:${process.env["SPECKEEPER_PORT"] ?? "4747"}`;

export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: fileURLToPath(new URL("../../dist/web", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    // No inline scripts or styles: the server's Content-Security-Policy allows 'self' only.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
    // changeOrigin sets Host to the API server's own, which its Host check requires.
    proxy: { "/api": { target: api, changeOrigin: true } },
  },
});
