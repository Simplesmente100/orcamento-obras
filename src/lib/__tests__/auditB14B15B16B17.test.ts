import { describe, expect, it } from "vitest";
import type { Budget } from "../../types";
import { calculateEvm } from "../evm";
import { calculateFinancialControl } from "../financialControl";
import { buildClientPortalSnapshot } from "../clientPortal";
import { calculateSchedule } from "../schedule";
import { generateScheduleFromBudget } from "../msproject";

function baseBudget(): Budget {
  return {
    id: "obra-audit-calc",
    name: "Obra Auditoria Calc",
    client: "Cliente",
    uf: "CE",
    bdiPadrao: "0",
    bdiDiferenciado: "0",
    defaultRegime: "DESONERADA",
    defaultSourceKey: "SINAPI",
    scheduleMonths: 6,
    schedule: {},
    measurements: [],
    expenses: [],
    purchaseOrders: [],
    stages: [
      {
        id: "st-mae",
        parentId: null,
        name: "Etapa Mae",
        order: 0,
        items: [
          {
            id: "it-mae",
            code: "1001",
            source_key: "SINAPI", kind: "COMPOSICAO" as const, reference_key: "2026-01", region: "CE", regime: "DESONERADA" as const,
            description: "Item da mae",
            unit: "UN",
            quantity: "1",
            baseUnitPrice: "100.00",
            manualUnitPrice: "100.00",
            priceStatus: "AVAILABLE" as const,
            useDifferentiatedBdi: false,
            category: "SERVICO" as const,
          },
        ],
      },
      {
        id: "st-filha",
        parentId: "st-mae",
        name: "Subetapa Filha",
        order: 1,
        items: [
          {
            id: "it-filha",
            code: "1002",
            source_key: "SINAPI", kind: "COMPOSICAO" as const, reference_key: "2026-01", region: "CE", regime: "DESONERADA" as const,
            description: "Item da filha",
            unit: "UN",
            quantity: "1",
            baseUnitPrice: "100.00",
            manualUnitPrice: "100.00",
            priceStatus: "AVAILABLE" as const,
            useDifferentiatedBdi: false,
            category: "SERVICO" as const,
          },
        ],
      },
    ],
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
  } as unknown as Budget;
}

describe("B14, B15, B16, B17 — Medições, Contagem Dupla, Cronograma Único e Alocação por Data", () => {
  it("B14: exclui medições DRAFT e REJECTED do EVM, controle financeiro e portal", () => {
    const b = baseBudget();
    b.measurements = [
      {
        id: "bm-draft",
        number: 1,
        title: "BM-01 Rascunho",
        date: "2026-01-15", periodStart: "2026-01-01", periodEnd: "2026-01-31", notes: "",
        status: "DRAFT",
        entries: { "it-mae": "1" },
      },
      {
        id: "bm-rej",
        number: 2,
        title: "BM-02 Rejeitada",
        date: "2026-02-15", periodStart: "2026-02-01", periodEnd: "2026-02-28", notes: "",
        status: "REJECTED",
        entries: { "it-filha": "1" },
      },
    ];

    const evm = calculateEvm(b, { periodIndex: 2 });
    expect(evm.ev.toNumber()).toBe(0);

    const fin = calculateFinancialControl(b);
    expect(fin.totalMeasured.toNumber()).toBe(0);

    const portal = buildClientPortalSnapshot(b, { name: "Empresa Teste", cnpj: "", creas: "", address: "", email: "", phone: "" } as never, { hideInternalCosts: true, includeRdoPhotos: false });
    expect(portal.kpis.measured).toBe(0);
  });

  it("B15: etapa-mãe com itens próprios e subetapa não é contada em dobro (total = 200, não 300)", () => {
    const b = baseBudget();
    const fin = calculateFinancialControl(b);
    expect(fin.totalBudgeted.toNumber()).toBe(200);
    const sumFinRows = fin.stageRows.reduce((acc, r) => acc + r.budgeted.toNumber(), 0);
    expect(sumFinRows).toBe(200);

    const evm = calculateEvm(b, { periodIndex: 1 });
    expect(evm.bac.toNumber()).toBe(200);
    const sumEvmRows = evm.stageRows.reduce((acc, r) => acc + r.bac.toNumber(), 0);
    expect(sumEvmRows).toBe(200);

    const portal = buildClientPortalSnapshot(b, { name: "Empresa Teste", cnpj: "", creas: "", address: "", email: "", phone: "" } as never, { hideInternalCosts: false, includeRdoPhotos: false });
    const sumPortalStages = portal.stages.reduce((acc, s) => acc + s.t, 0);
    expect(sumPortalStages).toBe(200);
  });

  it("B16: percentual lançado na etapa-mãe reflete igualmente no Cronograma, EVM e Portal; msProjectSchedule é fonte única", () => {
    const b = baseBudget();
    // Itens só na subetapa, percentual lançado na etapa principal
    b.stages[0].items = [];
    b.schedule = { "st-mae": ["100", "0", "0", "0", "0", "0"] };

    const sched = calculateSchedule(b);
    const evm = calculateEvm(b, { periodIndex: 1 });
    const portal = buildClientPortalSnapshot(b, { name: "Empresa Teste", cnpj: "", creas: "", address: "", email: "", phone: "" } as never, { hideInternalCosts: true, includeRdoPhotos: false });

    expect(sched.monthlyTotals[0].value.toNumber()).toBe(100);
    expect(evm.pv.toNumber()).toBe(100);
    expect(portal.curve[0].p).toBe(100);

    // Agora com msProjectSchedule definido (tela Cronograma) -> todas as telas leem dele
    const b2 = baseBudget();
    b2.schedule = {}; // schedule legado vazio
    b2.msProjectSchedule = generateScheduleFromBudget(b2, { projectStartDate: "2026-01-05" });
    const schedMs = calculateSchedule(b2);
    const evmMs = calculateEvm(b2, { periodIndex: 6 });
    const portalMs = buildClientPortalSnapshot(b2, { name: "Empresa Teste", cnpj: "", creas: "", address: "", email: "", phone: "" } as never, { hideInternalCosts: true, includeRdoPhotos: false });
    expect(schedMs.monthlyTotals.reduce((a, m) => a + m.value.toNumber(), 0)).toBeCloseTo(200, 1);
    expect(evmMs.pv.toNumber()).toBeCloseTo(200, 1);
    expect(portalMs.curve[portalMs.curve.length - 1].p).toBeCloseTo(200, 1);
  });

  it("B17: custo real do EVM cai no mês calendário real (Jan e Mai não colapsam no Mês 2)", () => {
    const b = baseBudget();
    b.expenses = [
      {
        id: "e-jan",
        invoiceNumber: "NF-1",
        description: "Pago Jan",
        stageId: "st-mae",
        supplierId: null,
        supplierName: "Forn",
        purchaseOrderId: null,
        costCenter: "Geral",
        dueDate: "2026-01-10",
        paidDate: "2026-01-10",
        amount: "50.00",
        status: "PAGO",
      },
      {
        id: "e-mai",
        invoiceNumber: "NF-2",
        description: "Pago Mai",
        stageId: "st-filha",
        supplierId: null,
        supplierName: "Forn",
        purchaseOrderId: null,
        costCenter: "Geral",
        dueDate: "2026-05-10",
        paidDate: "2026-05-10",
        amount: "80.00",
        status: "PAGO",
      },
    ];

    const evmM2 = calculateEvm(b, { periodIndex: 2, acMode: "PAID_ONLY" });
    // Até o Mês 2 (Jan-Fev), somente os R$ 50 de Janeiro entram (Maio é Mês 5!)
    expect(evmM2.ac.toNumber()).toBe(50);

    const evmM5 = calculateEvm(b, { periodIndex: 5, acMode: "PAID_ONLY" });
    expect(evmM5.ac.toNumber()).toBe(130);
  });
});
