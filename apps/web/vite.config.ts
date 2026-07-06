import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // Single-port LAN hosting: the UI is served on one address while the
    // matcher and relay stay bound to loopback behind these dev proxies.
    proxy: {
      "/matcher-api": { target: "http://127.0.0.1:8080", changeOrigin: true, rewrite: (path) => path.replace(/^\/matcher-api/, "") },
      "/matcher-ws": { target: "ws://127.0.0.1:8080", ws: true, rewrite: (path) => path.replace(/^\/matcher-ws/, "/ws") },
      "/relay-api": { target: "http://127.0.0.1:8787", changeOrigin: true, rewrite: (path) => path.replace(/^\/relay-api/, "") },
    },
  },
  preview: { port: 4173, strictPort: true },
});

