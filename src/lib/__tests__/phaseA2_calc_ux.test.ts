// @ts-nocheck — Node fs/path test for A2-CALC-009 & A2-UX-001
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { computeAbcCurve, type AbcInputEntry } from "../curvaAbc";

function listTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listTsxFiles(full));
    else if (full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

describe("A2-CALC-009 e A2-UX-001", () => {
  it("computeAbcCurve não lança TypeError quando source_key ou campos textuais estão ausentes em empates", () => {
    const entries = [
      {
        key: "k1",
        source_key: undefined as unknown as string,
        code: "001",
        description: "Item B",
        unit: "m2",
        category: "MATERIAIS",
        quantity: new Decimal(10),
        unitPrice: new Decimal(100),
        totalCost: new Decimal(1000),
      },
      {
        key: "k2",
        source_key: "sinapi",
        code: undefined as unknown as string,
        description: "Item A",
        unit: undefined as unknown as string,
        category: "MATERIAIS",
        quantity: new Decimal(10),
        unitPrice: new Decimal(100),
        totalCost: new Decimal(1000),
      },
    ] as AbcInputEntry[];

    const res = computeAbcCurve(entries);
    expect(res.rows).toHaveLength(2);
    expect(res.totalCost.toNumber()).toBe(2000);
  });

  it("nenhum componente em src/components/ usa window.confirm() ou confirm() nativo", () => {
    const compDir = resolve(__dirname, "../../components");
    const files = listTsxFiles(compDir);
    const offenders: string[] = [];
    for (const f of files) {
      const content = readFileSync(f, "utf8");
      if (/\b(?:window\.)?confirm\s*\(/.test(content)) {
        offenders.push(f);
      }
    }
    expect(offenders).toEqual([]);
  });
});
