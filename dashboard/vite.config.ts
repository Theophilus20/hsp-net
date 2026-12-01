import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: { viem: ["viem"], crypto: ["@noble/curves", "@noble/hashes"], react: ["react", "react-dom"] },
      },
    },
  },
  server: {
    port: 5173,
    fs: { allow: [".."] }, // docs/ lives at the repository root
    proxy: { "/api": "http://localhost:8787", "/ws": { target: "ws://localhost:8787", ws: true } },
  },
});
