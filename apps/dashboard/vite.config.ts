import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": "/src",
      "@rinci/api-client": "/../../packages/api-client/src/index.ts",
    },
  },
  server: {
    port: 5173,
    // The docs pages import Markdown from the repository's docs/ folder.
    fs: { allow: ["../.."] },
  },
  build: {
    sourcemap: true,
  },
});
