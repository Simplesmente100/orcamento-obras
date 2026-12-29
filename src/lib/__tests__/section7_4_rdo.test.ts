import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { deleteRdoPhotoFromIdb, loadRdoPhotoFromIdb, saveRdoPhotoToIdb } from "../rdoPhotoStore";
import { applyRdoProgressToSchedule, getRdoDatesByScheduleTask } from "../rdoScheduleSync";
import { toCloudBudgetPayload } from "../budgetSyncContract";
import { buildRdoPdfDoc } from "../exportRdoPdf";
import { createDemoBudget } from "../../data/demoBudget";
import type { RdoEntry } from "../../types";

describe("Seção 7.4 — Diário de Obras Digital (RDO, IndexedDB, GPS, Cronograma, PDF)", () => {
  it("salva e recupera fotos no IndexedDB e remove dataUrl grande no payload de sync da nuvem", async () => {
    const bigPhoto = "data:image/jpeg;base64," + "A".repeat(25_000);
    await saveRdoPhotoToIdb("photo-test-1", bigPhoto);
    const loaded = await loadRdoPhotoFromIdb("photo-test-1");
    expect(loaded).toBe(bigPhoto);

    const budget = createDemoBudget();
    budget.rdoEntries = [
      {
        id: "rdo-1", number: 1, date: "2026-12-28",
        weatherMorning: "SOL", weatherAfternoon: "NUBLADO", weatherNight: "SOL",
        workCondition: "NORMAL",
        workforce: [{ id: "w1", role: "Pedreiro", ownCount: 4, outsourcedCount: 0, hours: 8 }],
        equipment: [{ id: "e1", name: "Betoneira", quantity: 1, status: "OPERANDO" }],
        activities: [{ id: "a1", description: "Alvenaria térreo", scheduleTaskId: "task-1", percentDay: 15 }],
        occurrences: "", inspectionNotes: "Tudo regular",
        location: { lat: -3.7319, lng: -38.5267, source: "GPS" },
        structuredOccurrences: [{ id: "o1", type: "CLIMA", severity: "BAIXA", description: "Garôa leve às 16h" }],
        photos: [{ id: "photo-test-1", caption: "Frente de serviço", dataUrl: bigPhoto, storedInIdb: true }],
        status: "ASSINADO", approvedBy: "Eng. Lucas", approvedAt: "2026-12-28T18:00:00Z",
        createdAt: "2026-12-28T12:00:00Z",
      },
    ];

    const cloud = toCloudBudgetPayload(budget);
    expect(cloud.payload.rdoEntries?.[0].photos[0].dataUrl).toBe("");
    expect(cloud.payload.rdoEntries?.[0].photos[0].storedInIdb).toBe(true);

    await deleteRdoPhotoFromIdb("photo-test-1");
    expect(await loadRdoPhotoFromIdb("photo-test-1")).toBeNull();
  });

  it("relaciona dias de RDO ao cronograma e atualiza % apenas por ação explícita", () => {
    const budget = createDemoBudget();
    budget.msProjectSchedule = {
      projectStartDate: "2026-12-01", workweek: "MON_FRI", useBrazilianHolidays: true,
      updatedAt: "2026-12-28T00:00:00Z",
      tasks: [
        { id: "task-1", uid: 1, wbs: "1", name: "Alvenaria", parentId: null, durationDays: 10, predecessors: [], percentComplete: 20, cost: 10000, distributionCurve: "linear" },
      ],
    };
    const rdo: RdoEntry = {
      id: "rdo-2", number: 2, date: "2026-12-28",
      weatherMorning: "SOL", weatherAfternoon: "SOL", weatherNight: "SOL",
      workforce: [], equipment: [],
      activities: [{ id: "a1", description: "Alvenaria", scheduleTaskId: "task-1", percentDay: 25 }],
      occurrences: "", inspectionNotes: "", photos: [], status: "RASCUNHO", createdAt: "2026-12-28T12:00:00Z",
    };
    const datesMap = getRdoDatesByScheduleTask([rdo]);
    expect(datesMap["task-1"]).toEqual(["2026-12-28"]);

    const res = applyRdoProgressToSchedule(budget, rdo);
    expect(res.updatedTasks).toBe(1);
    expect(res.budget.msProjectSchedule?.tasks[0].percentComplete).toBe(45);
  });

  it("gera PDF do RDO com GPS, equipes/horas, ocorrências e assinatura", async () => {
    const budget = createDemoBudget();
    const rdo: RdoEntry = {
      id: "rdo-3", number: 3, date: "2026-12-28",
      weatherMorning: "SOL", weatherAfternoon: "CHUVA", weatherNight: "NUBLADO",
      workCondition: "PARCIAL",
      location: { lat: -3.7319, lng: -38.5267, source: "MAPA", address: "Fortaleza/CE" },
      workforce: [{ id: "w1", role: "Servente", ownCount: 2, outsourcedCount: 1, hours: 8 }],
      equipment: [{ id: "e1", name: "Vibrador", quantity: 1, status: "OPERANDO" }],
      activities: [{ id: "a1", description: "Concretagem pilares", percentDay: 10 }],
      structuredOccurrences: [{ id: "o1", type: "SEGURANCA", severity: "MEDIA", description: "Inspeção de EPIs realizada" }],
      occurrences: "Chuva às 15h", inspectionNotes: "Sem pendências",
      photos: [], status: "ASSINADO", approvedBy: "Eng. Lucas", approvedAt: "2026-12-28T18:00:00Z",
      createdAt: "2026-12-28T12:00:00Z",
    };
    const doc = await buildRdoPdfDoc(budget, rdo);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });
});