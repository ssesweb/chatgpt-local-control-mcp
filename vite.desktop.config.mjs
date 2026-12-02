import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const rendererSrcDir = path.join(rootDir, "desktop", "renderer-src");

export default defineConfig({
  root: rendererSrcDir,
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": rendererSrcDir,
    },
  },
  build: {
    outDir: path.join(rootDir, "desktop", "renderer-dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
