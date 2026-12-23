import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import pkg from "./package.json" with { type: "json" }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: {
    alias: {
      "@core": fileURLToPath(
        new URL("../../packages/core/src", import.meta.url),
      ),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  // PGlite ships its own WebAssembly and data files; don't pre-bundle it.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  server: { host: true },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 4000,
  },
})
