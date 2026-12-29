import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function swCacheVersionPlugin(): Plugin {
  return {
    name: "orcaobras-sw-cache-version",
    closeBundle() {
      const distDir = resolve(__dirname, "dist");
      const swPath = resolve(distDir, "sw.js");
      const indexPath = resolve(distDir, "index.html");
      if (!existsSync(swPath)) return;
      const seed = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : String(Date.now());
      const hash = createHash("sha256").update(seed).digest("hex").slice(0, 10);
      const sw = readFileSync(swPath, "utf8");
      const updated = sw.replace(
        /const CACHE_VERSION\s*=\s*"[^"]+";/,
        `const CACHE_VERSION = "orcaobras-${hash}";`
      );
      writeFileSync(swPath, updated, "utf8");
    },
  };
}

export default defineConfig({
  base: "/orcamento-obras/",
  plugins: [react(), swCacheVersionPlugin()],
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["sql.js", "web-ifc"],
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("react-dom") || id.includes("node_modules/react/") || id.includes("scheduler")) {
            return "react-vendor";
          }
          if (id.includes("recharts") || id.includes("d3-")) {
            return "charts-vendor";
          }
          if (id.includes("exceljs")) {
            return "excel-vendor";
          }
          if (id.includes("jspdf") || id.includes("html2canvas") || id.includes("dompurify")) {
            return "pdf-vendor";
          }
          if (id.includes("sql.js")) {
            return "sql-vendor";
          }
          if (id.includes("dxf-parser")) {
            return "dxf-vendor";
          }
          if (id.includes("leaflet")) {
            return "leaflet-vendor";
          }
          if (id.includes("pdfjs-dist")) {
            return "pdfjs-vendor";
          }
          if (id.includes("lucide-react")) {
            return "icons-vendor";
          }
        },
      },
    },
  },
});
