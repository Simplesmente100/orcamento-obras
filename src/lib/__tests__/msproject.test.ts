import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import type { MsProjectSchedule } from "../../types";
import { createDemoBudget } from "../../data/demoBudget";
import {
  addWorkingDays,
  computeMsProjectSchedule,
  createBaselineSnapshot,
  exportToMsProjectXml,
  formatPredecessors,
  generateScheduleFromBudget,
  getBrazilianHolidays,
  getEasterSunday,
  isWorkingDay,
  parsePredecessorString,
  syncScheduleCostsFromBudget,
  workingDaysBetween,
} from "../msproject";
import { buildMsProjectExcelBuffer } from "../exportMsProjectExcel";

describe("Motor MS Project — Calendário Brasileiro, Predecessoras, CPM, Físico-Financeiro e Exportações", () => {
  it("calcula corretamente dias úteis (Seg-Sex vs Seg-Sáb) e feriados nacionais brasileiros", () => {
    // 2026 Easter is April 5, 2026
    expect(getEasterSunday(2026)).toBe("2026-04-05");
    const holidays2026 = getBrazilianHolidays(2026);
    expect(holidays2026.has("2026-01-01")).toBe(true); // Ano Novo
    expect(holidays2026.has("2026-04-03")).toBe(true); // Sexta-Feira Santa
    expect(holidays2026.has("2026-04-21")).toBe(true); // Tiradentes
    expect(holidays2026.has("2026-06-04")).toBe(true); // Corpus Christi
    expect(holidays2026.has("2026-11-20")).toBe(true); // Consciência Negra

    // 2026-04-04 is Saturday
    expect(isWorkingDay("2026-04-04", { workweek: "MON_FRI", useBrazilianHolidays: true })).toBe(false);
    expect(isWorkingDay("2026-04-04", { workweek: "MON_SAT", useBrazilianHolidays: true })).toBe(true);
    // 2026-04-03 is Sexta-Feira Santa
    expect(isWorkingDay("2026-04-03", { workweek: "MON_FRI", useBrazilianHolidays: true })).toBe(false);
    expect(isWorkingDay("2026-04-03", { workweek: "MON_FRI", useBrazilianHolidays: false })).toBe(true);

    // 2026-04-02 (Thu) + 1 working day skips Good Friday (03), Sat (04), Sun (05) -> Mon 06
    expect(
      addWorkingDays("2026-04-02", 1, { workweek: "MON_FRI", useBrazilianHolidays: true })
    ).toBe("2026-04-06");

    expect(
      workingDaysBetween("2026-04-02", "2026-04-06", { workweek: "MON_FRI", useBrazilianHolidays: true })
    ).toBe(2);
  });

  it("faz parsing e formatação de predecessoras em EN (FS/SS/FF/SF) e PT-BR (TI/II/TT/IT) com lags", () => {
    const byRowIndex = new Map<number, string>([
      [1, "t1"],
      [2, "t2"],
      [3, "t3"],
      [4, "t4"],
    ]);
    const byWbs = new Map<string, string>([
      ["1.1", "t2"],
      ["1.2", "t3"],
    ]);

    const parsed = parsePredecessorString("2, 2FS+3d, 3II, 4TT-2d, 1IT+1", {
      byRowIndex,
      byWbs,
      selfTaskId: "t5",
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.predecessors).toEqual([
      { taskId: "t2", type: "FS", lagDays: 0 },
      { taskId: "t2", type: "FS", lagDays: 3 },
      { taskId: "t3", type: "SS", lagDays: 0 },
      { taskId: "t4", type: "FF", lagDays: -2 },
      { taskId: "t1", type: "SF", lagDays: 1 },
    ]);

    const byId = new Map<string, number>([
      ["t1", 1],
      ["t2", 2],
      ["t3", 3],
      ["t4", 4],
    ]);
    expect(formatPredecessors(parsed.predecessors, byId, "pt")).toBe(
      "2, 2TI+3d, 3II, 4TT-2d, 1IT+1d"
    );

    const wbsParsed = parsePredecessorString("1.1TI+2d", { byRowIndex, byWbs });
    expect(wbsParsed.predecessors).toEqual([{ taskId: "t2", type: "FS", lagDays: 2 }]);
  });

  it("calcula CPM corretamente com caminho crítico, folga total, folga livre, marcos e rollup EAP", () => {
    const schedule: MsProjectSchedule = {
      projectStartDate: "2026-03-02", // Monday
      workweek: "MON_FRI",
      useBrazilianHolidays: false,
      updatedAt: "2026-03-02T00:00:00.000Z",
      tasks: [
        {
          id: "sum-1",
          uid: 1,
          wbs: "1",
          name: "Etapa Estrutura",
          parentId: null,
          isSummary: true,
          durationDays: 0,
          predecessors: [],
          percentComplete: 0,
          cost: 0,
          distributionCurve: "linear",
        },
        {
          id: "a",
          uid: 2,
          wbs: "1.1",
          name: "Fundações",
          parentId: "sum-1",
          durationDays: 5,
          predecessors: [],
          percentComplete: 100,
          cost: 10000,
          distributionCurve: "linear",
        },
        {
          id: "b",
          uid: 3,
          wbs: "1.2",
          name: "Pilares e Vigas (Caminho Crítico)",
          parentId: "sum-1",
          durationDays: 10,
          predecessors: [{ taskId: "a", type: "FS", lagDays: 0 }],
          percentComplete: 50,
          cost: 20000,
          distributionCurve: "s-curve",
        },
        {
          id: "c",
          uid: 4,
          wbs: "1.3",
          name: "Muro Paralelo (Com Folga)",
          parentId: "sum-1",
          durationDays: 4,
          predecessors: [{ taskId: "a", type: "FS", lagDays: 0 }],
          percentComplete: 0,
          cost: 10000,
          distributionCurve: "front",
        },
        {
          id: "m1",
          uid: 5,
          wbs: "2",
          name: "Marco Entrega",
          parentId: null,
          isMilestone: true,
          durationDays: 0,
          predecessors: [
            { taskId: "b", type: "FS", lagDays: 0 },
            { taskId: "c", type: "FS", lagDays: 0 },
          ],
          percentComplete: 0,
          cost: 0,
          distributionCurve: "linear",
        },
      ],
    };

    const computed = computeMsProjectSchedule(schedule);
    expect(computed.hasCycle).toBe(false);

    const tA = computed.taskById.get("a")!;
    const tB = computed.taskById.get("b")!;
    const tC = computed.taskById.get("c")!;
    const tSum = computed.taskById.get("sum-1")!;
    const tMile = computed.taskById.get("m1")!;

    expect(tA.isCritical).toBe(true);
    expect(tA.totalFloat).toBe(0);
    expect(tB.isCritical).toBe(true);
    expect(tB.totalFloat).toBe(0);
    expect(tC.isCritical).toBe(false);
    expect(tC.totalFloat).toBe(6); // 10d - 4d = 6d float
    expect(tC.freeFloat).toBe(6);
    expect(tMile.isMilestone).toBe(true);
    expect(tMile.durationDays).toBe(0);
    expect(tMile.isCritical).toBe(true);

    // Rollup on summary task
    expect(tSum.isSummary).toBe(true);
    expect(tSum.startDate).toBe(tA.startDate);
    expect(tSum.finishDate).toBe(tB.finishDate);
    expect(tSum.durationDays).toBe(15);
    expect(tSum.cost).toBe(40000);
    // Weighted %: (10000*100 + 20000*50 + 10000*0) / 40000 = 50%
    expect(tSum.percentComplete).toBe(50);
  });

  it("detecta dependências circulares com segurança sem travar", () => {
    const schedule: MsProjectSchedule = {
      projectStartDate: "2026-03-02",
      workweek: "MON_FRI",
      useBrazilianHolidays: false,
      updatedAt: "2026-03-02T00:00:00.000Z",
      tasks: [
        {
          id: "x",
          uid: 1,
          wbs: "1",
          name: "Tarefa X",
          parentId: null,
          durationDays: 5,
          predecessors: [{ taskId: "y", type: "FS", lagDays: 0 }],
          percentComplete: 0,
          cost: 1000,
          distributionCurve: "linear",
        },
        {
          id: "y",
          uid: 2,
          wbs: "2",
          name: "Tarefa Y",
          parentId: null,
          durationDays: 5,
          predecessors: [{ taskId: "x", type: "FS", lagDays: 0 }],
          percentComplete: 0,
          cost: 1000,
          distributionCurve: "linear",
        },
      ],
    };

    const computed = computeMsProjectSchedule(schedule);
    expect(computed.hasCycle).toBe(true);
    expect(computed.cycleTaskIds.length).toBeGreaterThanOrEqual(2);
    expect(computed.warnings.length).toBeGreaterThan(0);
    expect(computed.tasks).toHaveLength(2);
  });

  it("distribui custos físico-financeiros fechando exatamente 100% sem erro de centavos", () => {
    const schedule: MsProjectSchedule = {
      projectStartDate: "2026-01-12",
      workweek: "MON_FRI",
      useBrazilianHolidays: true,
      updatedAt: "2026-01-12T00:00:00.000Z",
      tasks: [
        {
          id: "t1",
          uid: 1,
          wbs: "1",
          name: "Serviço S-Curve",
          parentId: null,
          durationDays: 45,
          predecessors: [],
          percentComplete: 40,
          cost: 100000.01,
          distributionCurve: "s-curve",
        },
        {
          id: "t2",
          uid: 2,
          wbs: "2",
          name: "Serviço Front",
          parentId: null,
          durationDays: 33,
          predecessors: [{ taskId: "t1", type: "SS", lagDays: 10 }],
          percentComplete: 25,
          cost: 33333.33,
          distributionCurve: "front",
        },
        {
          id: "t3",
          uid: 3,
          wbs: "3",
          name: "Serviço Back",
          parentId: null,
          durationDays: 27,
          predecessors: [{ taskId: "t2", type: "FS", lagDays: 0 }],
          percentComplete: 0,
          cost: 19999.99,
          distributionCurve: "back",
        },
      ],
    };

    const computed = computeMsProjectSchedule(schedule);
    // Each task's monthly costs must sum to its exact cost
    for (const ct of computed.tasks) {
      const sum = Math.round(
        Object.values(ct.monthlyCosts).reduce((a, b) => a + b, 0) * 100
      ) / 100;
      expect(sum).toBe(ct.cost);
    }

    // Total monthly planned sum must equal totalCost exactly
    const expectedTotal = 153333.33;
    expect(computed.kpis.totalCost).toBe(expectedTotal);
    const lastMonth = computed.months[computed.months.length - 1];
    expect(lastMonth.cumulativePlannedValue).toBe(expectedTotal);
    expect(lastMonth.cumulativePlannedPercent).toBe(100);
  });

  it("gera cronograma a partir do orçamento, sincroniza custos sem perder edições, salva baseline e exporta XML MSPDI e Excel", async () => {
    const budget = createDemoBudget();
    const generated = generateScheduleFromBudget(budget, {
      projectStartDate: "2026-04-01",
      workweek: "MON_FRI",
      useBrazilianHolidays: true,
    });
    expect(generated.tasks.length).toBeGreaterThan(3);

    // Edit a task duration and resource, then sync costs
    const firstLeafIdx = generated.tasks.findIndex((t) => !t.isSummary && !t.isMilestone);
    generated.tasks[firstLeafIdx] = {
      ...generated.tasks[firstLeafIdx],
      durationDays: 17,
      resource: "Equipe Alpha",
      percentComplete: 35,
    };

    const synced = syncScheduleCostsFromBudget(generated, budget);
    expect(synced.schedule.tasks[firstLeafIdx].durationDays).toBe(17);
    expect(synced.schedule.tasks[firstLeafIdx].resource).toBe("Equipe Alpha");
    expect(synced.schedule.tasks[firstLeafIdx].percentComplete).toBe(35);

    const computed = computeMsProjectSchedule(synced.schedule);
    const baseline = createBaselineSnapshot(computed, "Baseline Inicial");
    expect(Object.keys(baseline.tasks).length).toBe(computed.tasks.length);

    // Export XML MSPDI
    const xml = exportToMsProjectXml(synced.schedule, computed, budget.name);
    expect(xml).toContain('xmlns="http://schemas.microsoft.com/project"');
    expect(xml).toContain("<Tasks>");
    expect(xml).toContain("<PredecessorLink>");
    expect(xml).toContain("<Milestone>1</Milestone>");
    expect(xml).toContain("<Summary>1</Summary>");

    // Export Excel with native formulas
    const buf = await buildMsProjectExcelBuffer(budget, synced.schedule, computed);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.getWorksheet("Cronograma_Gantt")).toBeDefined();
    const wsFin = wb.getWorksheet("Fisico_Financeiro")!;
    expect(wsFin).toBeDefined();
    // Verify footer uses native SUM formula
    const totalRowIdx = 5 + computed.tasks.length;
    const totalCostCell = wsFin.getRow(totalRowIdx).getCell(3).value as { formula?: string };
    expect(totalCostCell?.formula).toContain("SUM(");
  });
});
