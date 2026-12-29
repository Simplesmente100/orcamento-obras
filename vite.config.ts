import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/orcamento-obras/",
  plugins: [react()],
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
          if (id.includes("node_modules/xlsx")) {
            return "sheetjs-vendor";
          }
          if (id.includes("jspdf") || id.includes("html2canvas") || id.includes("dompurify")) {
            return "pdf-vendor";
          }
          if (id.includes("sql.js")) {
            return "sql-vendor";
          }
          if (id.includes("web-ifc")) {
            return "webifc-vendor";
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
