import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { buildBudgetWorkbook } from "../exportExcel";
import { buildMeasurementBulletinExcelWorkbook } from "../exportMeasurement";
import { createMeasurementBulletin } from "../measurements";
import { DEFAULT_COMPANY } from "../storage";

describe("Fase B — A-CALC-002 (Excel ROUNDDOWN/ROUNDUP) e A-CALC-006 (Proteção Boletim de Medição)", () => {
  it("emite fórmulas ROUNDDOWN quando roundingConfig.mode='DOWN' e ROUNDUP quando 'UP' nos itens do Sintético", async () => {
    for (const [mode, expectedFn] of [
      ["DOWN", "ROUNDDOWN("],
      ["UP", "ROUNDUP("],
      ["HALF_UP", "ROUND("],
    ] as const) {
      const budget = createDemoBudget();
      budget.roundingConfig = { unitPriceDecimals: 2, totalDecimals: 2, quantityDecimals: 4, mode };
      const wb = await buildBudgetWorkbook(budget, [], DEFAULT_COMPANY, {
        mode: "LICITACAO_CAIXA",
        protectFormulas: true,
      });
      const ws = wb.getWorksheet("Sintético")!;
      let checked = 0;
      ws.eachRow((row) => {
        // Linhas de item possuem preço unitário numérico na coluna K
        if (typeof row.getCell("K").value !== "number") return;
        for (const col of ["M", "N", "O"]) {
          const val = row.getCell(col).value;
          if (val && typeof val === "object" && "formula" in val && typeof val.formula === "string") {
            expect(val.formula.startsWith(expectedFn)).toBe(true);
            checked++;
          }
        }
      });
      expect(checked).toBeGreaterThan(0);
    }
  });

  it("aplica proteção de fórmulas no Boletim de Medição Excel liberando apenas quantidades medidas (quando editável)", async () => {
    const budget = createDemoBudget();
    budget.roundingConfig = { unitPriceDecimals: 2, totalDecimals: 2, quantityDecimals: 4, mode: "DOWN" };
    const bulletin = createMeasurementBulletin(budget, {
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
      responsible: "Eng. Teste",
      actor: "Teste",
    });
    budget.measurements = [bulletin];

    const wb = await buildMeasurementBulletinExcelWorkbook(budget, bulletin.id, DEFAULT_COMPANY, []);
    const ws = wb.worksheets[0];
    const wsHist = wb.getWorksheet("Historico_Trilha")!;

    expect(ws).toBeTruthy();
    expect((ws.model as unknown as { sheetProtection?: unknown }).sheetProtection).toBeTruthy();
    expect((wsHist.model as unknown as { sheetProtection?: unknown }).sheetProtection).toBeTruthy();

    let foundRoundDown = false;
    ws.eachRow((row) => {
      const kVal = row.getCell("K").value;
      if (kVal && typeof kVal === "object" && "formula" in kVal && typeof kVal.formula === "string") {
        if (kVal.formula.startsWith("ROUNDDOWN(")) foundRoundDown = true;
      }
    });
    expect(foundRoundDown).toBe(true);
  });
});
