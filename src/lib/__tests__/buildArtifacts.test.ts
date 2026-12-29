// @ts-nocheck — Node fs/path test for Vite build artifacts
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Build artifacts — A2-PERF-001 e A2-PWA-001", () => {
  const rootDir = resolve(__dirname, "../../..");
  const distDir = resolve(rootDir, "dist");

  it("vite.config.ts não duplica web-ifc em manualChunks e inclui plugin de versionamento do SW", () => {
    const cfg = readFileSync(resolve(rootDir, "vite.config.ts"), "utf8");
    expect(cfg).not.toContain("webifc-vendor");
    expect(cfg).toContain("swCacheVersionPlugin");
  });

  it("dist/ contém no máximo 1 chunk web-ifc e dist/sw.js tem CACHE_VERSION dinâmica", () => {
    if (!existsSync(distDir)) return;
    const assetsDir = resolve(distDir, "assets");
    if (existsSync(assetsDir)) {
      const ifcChunks = readdirSync(assetsDir).filter(
        (f) => f.toLowerCase().includes("ifc") && f.endsWith(".js")
      );
      expect(ifcChunks.length).toBeLessThanOrEqual(1);
    }
    const swPath = resolve(distDir, "sw.js");
    if (existsSync(swPath)) {
      const sw = readFileSync(swPath, "utf8");
      expect(sw).toMatch(/const CACHE_VERSION = "orcaobras-[a-f0-9]{10}";/);
    }
  });
});
