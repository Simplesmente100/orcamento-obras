import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { resolveEffectiveSchedule } from "../schedule";
import { calculateEvm } from "../evm";
import { buildClientPortalSnapshot, mapApiPortalToSnapshot } from "../clientPortal";
import { generateScheduleFromBudget } from "../msproject";
import { generateScheduleFromGantt, buildGanttFromBudgetStages } from "../ganttCpm";

import type { Budget } from "../../types";

describe("Reauditoria B16, B17 e N5 (frontend)", () => {
  it("B16 (parte 2): sem cronograma salvo, PV do EVM e do Portal seguem a prévia do Cronograma", () => {
    const base = createDemoBudget();
    const budget: Budget = {
      ...base,
      schedule: {},
      msProjectSchedule: undefined,
      gantt: {
        projectStartDate: "2026-11-02",
        calendarMode: "DIAS_UTEIS",
        tasks: [],
      },
    };

    const preview = generateScheduleFromBudget(budget, {
      projectStartDate: "2026-11-02",
      workweek: "MON_FRI",
      useBrazilianHolidays: true,
    });
    const budgetWithSavedPreview: Budget = {
      ...budget,
      msProjectSchedule: preview,
    };

    const effUnsaved = resolveEffectiveSchedule(budget);
    const effSaved = resolveEffectiveSchedule(budgetWithSavedPreview);

    expect(effUnsaved.months).toBe(effSaved.months);
    expect(effUnsaved.monthlyTotals.map((v) => v.toFixed(2))).toEqual(
      effSaved.monthlyTotals.map((v) => v.toFixed(2))
    );

    const evmUnsaved = calculateEvm(budget, { periodIndex: 1 });
    const evmSaved = calculateEvm(budgetWithSavedPreview, { periodIndex: 1 });
    expect(evmUnsaved.pv.toFixed(2)).toBe(evmSaved.pv.toFixed(2));
  });

  it("B16 (parte 1): aplicar Gantt atualiza EVM e Portal mesmo quando havia msProjectSchedule salvo", () => {
    const base = createDemoBudget();
    const savedMs = generateScheduleFromBudget(base, {
      projectStartDate: "2026-11-02",
      workweek: "MON_FRI",
      useBrazilianHolidays: true,
    });
    const ganttPlan = buildGanttFromBudgetStages(base, "2026-11-02");
    // Estende a primeira atividade para 90 dias para gerar curva diferente da prévia curta
    const modifiedPlan = {
      ...ganttPlan,
      tasks: ganttPlan.tasks.map((t, idx) => (idx === 0 ? { ...t, durationDays: 90 } : t)),
    };
    const { scheduleMonths, schedule } = generateScheduleFromGantt(modifiedPlan);

    // Aplicar o Gantt mantém o cronograma salvo e registra que o Gantt passa a valer.
    const afterGanttApply: Budget = {
      ...base,
      msProjectSchedule: savedMs,
      scheduleSource: "gantt",
      gantt: modifiedPlan,
      scheduleMonths,
      schedule,
    };
    const beforeGanttApply: Budget = {
      ...base,
      msProjectSchedule: savedMs,
    };

    const effBefore = resolveEffectiveSchedule(beforeGanttApply);
    const effAfter = resolveEffectiveSchedule(afterGanttApply);
    expect(afterGanttApply.msProjectSchedule?.tasks.length).toBe(savedMs.tasks.length);
    expect(effAfter.source).toBe("schedule");
    expect(effAfter.monthlyTotals[0].toFixed(2)).not.toBe(effBefore.monthlyTotals[0].toFixed(2));

    const editedAgain: Budget = { ...afterGanttApply, scheduleSource: "msproject" };
    const effEdited = resolveEffectiveSchedule(editedAgain);
    expect(effEdited.source).toBe("msproject");
    const trimZeros = (values: Array<{ toFixed: (digits: number) => string }>) => {
      const out = values.map((v) => v.toFixed(2));
      while (out.length > 0 && out[out.length - 1] === "0.00") out.pop();
      return out;
    };
    expect(trimZeros(effEdited.monthlyTotals)).toEqual(trimZeros(effBefore.monthlyTotals));
  });

  it("B17: curva S do portal usa a data da medição (não a ordem do boletim)", () => {
    const base = createDemoBudget();
    const firstStage = base.stages.find((s) => s.items.length > 0)!;
    const firstItem = firstStage.items[0];
    const budget: Budget = {
      ...base,
      scheduleMonths: 6,
      msProjectSchedule: undefined,
      schedule: {
        [firstStage.id]: ["20", "20", "20", "20", "10", "10"],
      },
      createdAt: "2026-01-05T10:00:00.000Z",
      expenses: [],
      measurements: [
        {
          id: "bm-month3",
          number: 1,
          title: "Medição de Março",
          date: "2026-03-15",
          periodStart: "2026-03-01",
          periodEnd: "2026-03-15",
          notes: "",
          status: "APPROVED",
          entries: { [firstItem.id]: firstItem.quantity },
        },
      ],
    };

    const snap = buildClientPortalSnapshot(budget, {
      razaoSocial: "Construtora Teste",
      cnpj: "",
      endereco: "",
      cidadeUf: "Fortaleza/CE",
      telefone: "",
      email: "",
      responsavelTecnico: "Eng. Teste",
      creaCau: "CREA-CE 123",
      logoDataUrl: null,
    }, {
      hideInternalCosts: true,
      includeRdoPhotos: false,
    });
    // Mês 1 (Jan) e Mês 2 (Fev) devem ter acumulado 0; Mês 3 (Mar) deve ter o valor medido
    expect(snap.curve[0].a).toBe(0);
    expect(snap.curve[1].a).toBe(0);
    expect(snap.curve[2].a).toBeGreaterThan(0);
    expect(snap.curve[3].a).toBeNull();
  });

  it("N5: mapApiPortalToSnapshot popula avanço, medido por etapa e boletins aprovados", () => {
    const snap = mapApiPortalToSnapshot({
      portal: { title: "Portal N5", hide_internal_costs: true },
      budget: { id: "bud-n5", name: "Obra N5", uf: "CE", updated_at: "2026-12-30T10:00:00Z" },
      summary: {
        total_price: "1250.00",
        measured_total: "500.00",
        remaining_total: "750.00",
        progress_pct: "40.00",
      },
      stages: [
        { stage_code: "01", name: "Estrutura", total_price: "1250.00", measured_price: "500.00", progress_pct: "40.00" },
      ],
      bulletins: [
        { number: 1, title: "1ª Medição", date: "2026-12-10", total_price: "500.00", progress_pct: "40.00" },
      ],
    } as Parameters<typeof mapApiPortalToSnapshot>[0]);

    expect(snap.kpis.contracted).toBe(1250);
    expect(snap.kpis.measured).toBe(500);
    expect(snap.kpis.remaining).toBe(750);
    expect(snap.kpis.progressPct).toBe(40);
    expect(snap.stages[0].m).toBe(500);
    expect(snap.stages[0].p).toBe(40);
    expect(snap.bulletins).toHaveLength(1);
    expect(snap.bulletins[0].val).toBe(500);
  });
});
