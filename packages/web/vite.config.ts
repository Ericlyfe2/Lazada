import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => ({
  // The Auth URL is public; take it from the same variable the API uses (root .env, or the host's env).
  define: {
    "import.meta.env.VITE_NEON_AUTH_URL": JSON.stringify(process.env["NEON_AUTH_BASE_URL"] ?? loadEnv(mode, "../..", "NEON_AUTH_")["NEON_AUTH_BASE_URL"] ?? ""),
  },
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        // stable vendor chunks stay cached across app deploys
        manualChunks: { react: ["react", "react-dom"], router: ["react-router"], query: ["@tanstack/react-query"] },
      },
    },
  },
  server: { port: 5173, proxy: { "/api": "http://localhost:4000" } },
  preview: { port: 4173, proxy: { "/api": "http://localhost:4000" } },
}));
