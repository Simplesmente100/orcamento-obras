import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/orcamento-obras/",
  plugins: [react()],
  optimizeDeps: {
    exclude: ["sql.js"],
  },
  build: {
    chunkSizeWarningLimit: 1200,
  },
});
