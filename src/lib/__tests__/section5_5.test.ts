import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";
import type { Budget, CompanySettings, MeasurementBulletin } from "../../types";
import {
  approveMeasurementBulletin,
  calculateApprovedAccumulated,
  calculateBulletin,
  createMeasurementBulletin,
  normalizeMeasurementBulletin,
  rejectMeasurementBulletin,
  reopenMeasurementBulletin,
  submitMeasurementBulletin,
  syncMeasurementsToMsProjectSchedule,
  updateMeasurementEntry,
  updateMeasurementMeta,
} from "../measurements";
import {
  buildMeasurementBulletinExcelWorkbook,
  buildMeasurementBulletinPdf,
} from "../exportMeasurement";
import { fromCloudBudgetPayload, toCloudBudgetPayload } from "../budgetSyncContract";
import { computeMsProjectSchedule, generateScheduleFromBudget } from "../msproject";

const SAMPLE_PNG_LOGO =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const SAMPLE_COMPANY: CompanySettings = {
  razaoSocial: "Construtora Modelo Ltda",
  cnpj: "12.345.678/0001-90",
  endereco: "Av. Beira Mar, 1000",
  cidadeUf: "Fortaleza/CE",
  telefone: "(85) 3333-4444",
  email: "engenharia@modelo.com.br",
  responsavelTecnico: "Eng. Lucas Moreira",
  responsavelTitulo: "Engenheiro Civil",
  creaCau: "CREA-CE 12345-D",
  artRrt: "ART-2026-998877",
  logoDataUrl: SAMPLE_PNG_LOGO,
};

function makeCleanBudget(): Budget {
  const b = createDemoBudget();
  return {
    ...b,
    obraEndereco: "Rua das Obras, 500",
    clientDocument: "98.765.432/0001-10",
    processoLicitacao: "Concorrência 015/2026",
    responsavelTecnico: "Eng. Lucas Moreira",
    responsavelTitulo: "Engenheiro Civil",
    creaCau: "CREA-CE 12345-D",
    artRrt: "ART-2026-998877",
    measurements: [],
  };
}

describe("Seção 5.5 — Medições Físico-Financeiras", () => {
  it("1. Calcula acumulados, saldos e percentuais com várias medições usando apenas APROVADAS no acumulado", () => {
    let budget = makeCleanBudget();
    const firstItem = budget.stages[0].items[0];
    const contracted = Number(firstItem.quantity);
    expect(contracted).toBeGreaterThan(10);

    // Medição 1: 20% -> APROVADA
    const q1 = (contracted * 0.2).toFixed(2);
    let m1 = createMeasurementBulletin(budget, { actor: "Eng. Ana", title: "Medição nº 1" });
    m1 = updateMeasurementEntry(m1, firstItem.id, q1, "Eng. Ana").bulletin!;
    budget = { ...budget, measurements: [m1] };
    m1 = submitMeasurementBulletin(budget, m1.id, "Eng. Ana", "OWNER", DEMO_BASES).bulletin!;
    budget = { ...budget, measurements: [m1] };
    m1 = approveMeasurementBulletin(budget, m1.id, "Eng. Fiscal", "ADMIN", "OK", DEMO_BASES).bulletin!;
    budget = { ...budget, measurements: [m1] };

    // Medição 2: 30% -> RASCUNHO (NÃO deve entrar no acumulado da Medição 3 nem no global aprovado)
    const q2 = (contracted * 0.3).toFixed(2);
    let m2 = createMeasurementBulletin(budget, { actor: "Eng. Ana", title: "Medição nº 2 (Rascunho)" });
    m2 = updateMeasurementEntry(m2, firstItem.id, q2, "Eng. Ana").bulletin!;
    budget = { ...budget, measurements: [m1, m2] };

    // Medição 3: 25% -> RASCUNHO (deve ver apenas m1 no previousQty!)
    const q3 = (contracted * 0.25).toFixed(2);
    let m3 = createMeasurementBulletin(budget, { actor: "Eng. Ana", title: "Medição nº 3" });
    m3 = updateMeasurementEntry(m3, firstItem.id, q3, "Eng. Ana").bulletin!;
    budget = { ...budget, measurements: [m1, m2, m3] };

    const calc3 = calculateBulletin(budget, m3.id, DEMO_BASES)!;
    const row3 = calc3.rows.find((r) => r.computed.item.id === firstItem.id)!;

    expect(row3.previousQty.toNumber()).toBeCloseTo(Number(q1), 2);
    expect(row3.currentQty.toNumber()).toBeCloseTo(Number(q3), 2);
    expect(row3.accumulatedQty.toNumber()).toBeCloseTo(Number(q1) + Number(q3), 2);
    expect(row3.balanceQty.toNumber()).toBeCloseTo(contracted - Number(q1) - Number(q3), 2);
    expect(row3.executedPercent.toNumber()).toBeCloseTo(45, 1);
    expect(calc3.stageSummaries.length).toBeGreaterThan(0);

    // Acumulado global aprovado considera apenas m1 (20%)
    const globalApproved = calculateApprovedAccumulated(budget, DEMO_BASES);
    expect(globalApproved.approvedBulletinCount).toBe(1);
    expect(globalApproved.byItemId[firstItem.id].approvedQty.toNumber()).toBeCloseTo(Number(q1), 2);
    expect(globalApproved.byItemId[firstItem.id].executedPercent.toNumber()).toBeCloseTo(20, 1);
  });

  it("2. Bloqueia envio quando quantidade é negativa ou excede o saldo contratual", () => {
    let budget = makeCleanBudget();
    const firstItem = budget.stages[0].items[0];
    const contracted = Number(firstItem.quantity);

    // Quantidade negativa
    let mNeg = createMeasurementBulletin(budget, { actor: "Eng. Ana" });
    mNeg = updateMeasurementEntry(mNeg, firstItem.id, "-5", "Eng. Ana").bulletin!;
    budget = { ...budget, measurements: [mNeg] };

    const calcNeg = calculateBulletin(budget, mNeg.id, DEMO_BASES)!;
    expect(calcNeg.hasValidationErrors).toBe(true);
    expect(calcNeg.canSubmit).toBe(false);
    expect(calcNeg.validationIssues[0].kind).toBe("NEGATIVE");

    const submitNeg = submitMeasurementBulletin(budget, mNeg.id, "Eng. Ana", "OWNER", DEMO_BASES);
    expect(submitNeg.ok).toBe(false);

    // Quantidade acima do saldo
    let mOver = createMeasurementBulletin(budget, { actor: "Eng. Ana" });
    mOver = updateMeasurementEntry(mOver, firstItem.id, String(contracted + 1), "Eng. Ana").bulletin!;
    budget = { ...budget, measurements: [mOver] };

    const calcOver = calculateBulletin(budget, mOver.id, DEMO_BASES)!;
    expect(calcOver.hasValidationErrors).toBe(true);
    expect(calcOver.validationIssues[0].kind).toBe("EXCEEDS_BALANCE");

    const submitOver = submitMeasurementBulletin(budget, mOver.id, "Eng. Ana", "OWNER", DEMO_BASES);
    expect(submitOver.ok).toBe(false);
  });

  it("3. Fluxo completo DRAFT -> SUBMITTED -> REJECTED (motivo obrigatório) -> REOPENED -> APPROVED (imutável) + RBAC", () => {
    let budget = makeCleanBudget();
    const firstItem = budget.stages[0].items[0];

    let m = createMeasurementBulletin(budget, { actor: "Orçamentista João" });
    m = updateMeasurementEntry(m, firstItem.id, "10", "Orçamentista João", "Medido em campo").bulletin!;
    budget = { ...budget, measurements: [m] };

    // VISUALIZADOR não pode enviar
    expect(submitMeasurementBulletin(budget, m.id, "Cliente", "VISUALIZADOR", DEMO_BASES).ok).toBe(false);

    // Enviar (DRAFT -> SUBMITTED)
    const subRes = submitMeasurementBulletin(budget, m.id, "Orçamentista João", "ORCAMENTISTA", DEMO_BASES);
    expect(subRes.ok).toBe(true);
    m = subRes.bulletin!;
    expect(m.status).toBe("SUBMITTED");
    budget = { ...budget, measurements: [m] };

    // ORCAMENTISTA e VISUALIZADOR não podem aprovar/rejeitar
    expect(approveMeasurementBulletin(budget, m.id, "João", "ORCAMENTISTA", undefined, DEMO_BASES).ok).toBe(false);
    expect(rejectMeasurementBulletin(m, "Cliente", "VISUALIZADOR", "Motivo").ok).toBe(false);

    // Rejeição exige motivo não-vazio
    const rejEmpty = rejectMeasurementBulletin(m, "Eng. Fiscal", "ENGENHEIRO_OBRA", "   ");
    expect(rejEmpty.ok).toBe(false);

    // Rejeição com motivo válido
    const rejOk = rejectMeasurementBulletin(
      m,
      "Eng. Fiscal",
      "ENGENHEIRO_OBRA",
      "Divergência de 2 m² na conferência do RDO."
    );
    expect(rejOk.ok).toBe(true);
    m = rejOk.bulletin!;
    expect(m.status).toBe("REJECTED");
    expect(m.rejectionReason).toContain("Divergência");

    // Rejeitada não pode ser editada diretamente sem reabrir
    expect(updateMeasurementEntry(m, firstItem.id, "8", "João").ok).toBe(false);

    // Reabrir como rascunho
    const reopenRes = reopenMeasurementBulletin(m, "Orçamentista João", "ORCAMENTISTA");
    expect(reopenRes.ok).toBe(true);
    m = reopenRes.bulletin!;
    expect(m.status).toBe("DRAFT");

    // Corrigir para 8 e reenviar
    m = updateMeasurementEntry(m, firstItem.id, "8", "Orçamentista João").bulletin!;
    budget = { ...budget, measurements: [m] };
    m = submitMeasurementBulletin(budget, m.id, "Orçamentista João", "ORCAMENTISTA", DEMO_BASES).bulletin!;
    budget = { ...budget, measurements: [m] };

    // Aprovar
    const appRes = approveMeasurementBulletin(budget, m.id, "Eng. Fiscal", "OWNER", "Conferido", DEMO_BASES);
    expect(appRes.ok).toBe(true);
    m = appRes.bulletin!;
    expect(m.status).toBe("APPROVED");
    expect(m.approvedBy).toBe("Eng. Fiscal");
    expect(m.rejectionReason).toBeNull();

    // Imutabilidade da medição aprovada
    expect(updateMeasurementEntry(m, firstItem.id, "9", "Eng. Fiscal").ok).toBe(false);
    expect(updateMeasurementMeta(m, { title: "Alterado" }, "Eng. Fiscal").ok).toBe(false);
    expect(rejectMeasurementBulletin(m, "Eng. Fiscal", "OWNER", "Tentar rejeitar").ok).toBe(false);
    expect(reopenMeasurementBulletin(m, "Eng. Fiscal", "OWNER").ok).toBe(false);

    // Trilha de eventos completa
    const actions = (m.history ?? []).map((h) => h.action);
    expect(actions).toContain("CREATED");
    expect(actions).toContain("SUBMITTED");
    expect(actions).toContain("REJECTED");
    expect(actions).toContain("REOPENED");
    expect(actions).toContain("APPROVED");
  });

  it("4. Migra retrocompatibilmente medições legadas sem status ou history", () => {
    const legacy: MeasurementBulletin = {
      id: "bm-legacy-1",
      number: 1,
      title: "Medição Antiga",
      date: "2026-10-01",
      periodStart: "2026-09-01",
      periodEnd: "2026-09-30",
      notes: "Salva antes da Seção 5.5",
      entries: { "it-1": "50" },
    };

    const migrated = normalizeMeasurementBulletin(legacy);
    expect(migrated.status).toBe("APPROVED");
    expect(migrated.entryNotes).toEqual({});
    expect(migrated.history && migrated.history.length).toBeGreaterThan(0);
    expect(migrated.entries["it-1"]).toBe("50");
  });

  it("5. Gera Boletim de Medição em PDF (com marca d'água quando não aprovada e motivo de rejeição) e Excel (.xlsx com fórmulas nativas)", async () => {
    let budget = makeCleanBudget();
    const firstItem = budget.stages[0].items[0];
    let m = createMeasurementBulletin(budget, {
      actor: "Eng. Lucas",
      responsible: "Eng. Lucas Moreira",
      title: "Medição nº 1 — Infraestrutura",
      notes: "Serviços conferidos em obra.",
    });
    m = updateMeasurementEntry(m, firstItem.id, "25", "Eng. Lucas", "Trecho norte").bulletin!;
    budget = { ...budget, measurements: [m] };

    // PDF Rascunho (com marca d'água RASCUNHO)
    const draftDoc = buildMeasurementBulletinPdf(budget, m.id, SAMPLE_COMPANY, DEMO_BASES);
    expect(draftDoc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
    const draftBytes = draftDoc.output("arraybuffer");
    expect(draftBytes.byteLength).toBeGreaterThan(1500);

    // Submete e rejeita -> PDF com motivo de rejeição
    m = submitMeasurementBulletin(budget, m.id, "Eng. Lucas", "OWNER", DEMO_BASES).bulletin!;
    m = rejectMeasurementBulletin(m, "Fiscal", "ADMIN", "Falta ensaio de slump do concreto.").bulletin!;
    budget = { ...budget, measurements: [m] };
    const rejectedDoc = buildMeasurementBulletinPdf(budget, m.id, SAMPLE_COMPANY, DEMO_BASES);
    expect(rejectedDoc.getNumberOfPages()).toBeGreaterThanOrEqual(1);

    // Excel com fórmulas nativas e aba de histórico
    const wb = await buildMeasurementBulletinExcelWorkbook(budget, m.id, SAMPLE_COMPANY, DEMO_BASES);
    expect(wb.worksheets.length).toBe(2);
    expect(wb.worksheets[0].name).toContain("Boletim_Medicao_1");
    expect(wb.worksheets[1].name).toBe("Historico_Trilha");

    // Verifica que existem fórmulas nativas na planilha
    let formulaCount = 0;
    wb.worksheets[0].eachRow((row) => {
      row.eachCell((cell) => {
        if (typeof cell.value === "object" && cell.value && "formula" in cell.value) {
          formulaCount++;
        }
      });
    });
    expect(formulaCount).toBeGreaterThan(5);

    const xlsxBuf = await wb.xlsx.writeBuffer();
    expect(xlsxBuf.byteLength).toBeGreaterThan(2000);
  });

  it("6. Round-trip do contrato de sincronização preserva medições, status, rejeição, observações e trilha", () => {
    let budget = makeCleanBudget();
    const firstItem = budget.stages[0].items[0];
    let m = createMeasurementBulletin(budget, { actor: "Eng. Lucas", responsible: "Eng. Lucas" });
    m = updateMeasurementEntry(m, firstItem.id, "12", "Eng. Lucas", "Lote A").bulletin!;
    budget = { ...budget, measurements: [m] };
    m = submitMeasurementBulletin(budget, m.id, "Eng. Lucas", "OWNER", DEMO_BASES).bulletin!;
    m = rejectMeasurementBulletin(m, "Fiscal", "ADMIN", "Ajustar unidade").bulletin!;
    budget = { ...budget, measurements: [m] };

    const cloudReq = toCloudBudgetPayload(budget);
    const restored = fromCloudBudgetPayload({
      id: budget.id,
      name: cloudReq.name,
      version: 2,
      updated_at: "2026-12-28T21:00:00Z",
      payload: cloudReq.payload,
      uf: cloudReq.uf,
      default_source_key: cloudReq.default_source_key,
      default_regime: cloudReq.default_regime,
    });

    expect(restored.measurements).toHaveLength(1);
    expect(restored.measurements[0].status).toBe("REJECTED");
    expect(restored.measurements[0].rejectionReason).toBe("Ajustar unidade");
    expect(restored.measurements[0].entryNotes?.[firstItem.id]).toBe("Lote A");
    expect(restored.measurements[0].history?.length).toBeGreaterThanOrEqual(3);
  });

  it("7. Integração explícita atualiza % concluído do Cronograma MS Project e reflete na Curva S Realizado", () => {
    let budget = makeCleanBudget();
    budget.msProjectSchedule = generateScheduleFromBudget(budget, { projectStartDate: "2026-11-10" });
    const firstItem = budget.stages[0].items[0];
    const halfQty = (Number(firstItem.quantity) * 0.5).toFixed(2);

    // Medição aprovada de 50% no primeiro item
    let m = createMeasurementBulletin(budget, { actor: "Eng. Lucas" });
    m = updateMeasurementEntry(m, firstItem.id, halfQty, "Eng. Lucas").bulletin!;
    budget = { ...budget, measurements: [m] };
    m = submitMeasurementBulletin(budget, m.id, "Eng. Lucas", "OWNER", DEMO_BASES).bulletin!;
    budget = { ...budget, measurements: [m] };
    m = approveMeasurementBulletin(budget, m.id, "Fiscal", "OWNER", undefined, DEMO_BASES).bulletin!;
    budget = { ...budget, measurements: [m] };

    const syncRes = syncMeasurementsToMsProjectSchedule(budget, DEMO_BASES);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.itemsMatched).toBeGreaterThan(0);
    expect(syncRes.updatedCount).toBeGreaterThan(0);

    const updatedTask = syncRes.schedule!.tasks.find((t) => t.budgetItemId === firstItem.id);
    expect(updatedTask).toBeDefined();
    expect(updatedTask!.percentComplete).toBeCloseTo(50, 1);

    const computedSchedule = computeMsProjectSchedule(syncRes.schedule!);
    expect(computedSchedule.kpis.globalPercentComplete).toBeGreaterThan(0);
    const totalActualCurveS = computedSchedule.months.reduce((sum, row) => sum + row.actualValue, 0);
    expect(totalActualCurveS).toBeGreaterThan(0);
  });
});
