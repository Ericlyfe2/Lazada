import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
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
});
