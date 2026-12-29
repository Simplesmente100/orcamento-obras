import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { aoaToObjects, readSafeWorkbook } from "../safeSpreadsheet";
import { parseProposedBudgetFromSpreadsheet } from "../autoAudit";
import { parseSpreadsheetBuffer } from "../excelImporter";
import { parseQtoSpreadsheet } from "../ifcParser";

describe("Fase B — A-CALC-003 (Substituição do xlsx vulnerável por ExcelJS seguro)", () => {
  it("rejeita planilha maliciosa com cabeçalho __proto__ / constructor sem poluir Object.prototype", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Planilha1");
    ws.addRow(["__proto__", "Codigo", "Preco"]);
    ws.addRow(['{"polluted":true}', "1001", "10,00"]);
    const buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;

    const safe = await readSafeWorkbook(buf, { fileName: "malicioso.xlsx" });
    expect(() => aoaToObjects(safe.sheetsAoa["Planilha1"])).toThrow(/chave proibida/i);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("rejeita planilha maliciosa com aba nomeada __proto__ ou constructor", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("constructor");
    ws.addRow(["Codigo", "Preco"]);
    ws.addRow(["1001", "10,00"]);
    const buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;

    await expect(readSafeWorkbook(buf, { fileName: "malicioso_aba.xlsx" })).rejects.toThrow(
      /chave proibida/i
    );
  });

  it("rejeita arquivo acima do limite de tamanho e formato .xls legado", async () => {
    const tiny = new Uint8Array([1, 2, 3, 4, 5]);
    await expect(
      readSafeWorkbook(tiny, { fileName: "grande.xlsx", maxBytes: 4 })
    ).rejects.toThrow(/limite máximo/i);

    await expect(
      readSafeWorkbook(tiny, { fileName: "legado.xls" })
    ).rejects.toThrow(/.xls legado/i);
  });

  it("mantém os importadores de proposta, orçamento e QTO funcionando com .xlsx e .csv", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Proposta");
    ws.addRow(["Etapa", "Codigo", "Descricao", "Unidade", "Quantidade", "Preco"]);
    ws.addRow(["1. Fundacao", "93358", "Escavacao manual", "M3", 10, "45,50"]);
    const buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;

    const proposed = await parseProposedBudgetFromSpreadsheet(buf, "proposta.xlsx");
    expect(proposed).toHaveLength(1);
    expect(proposed[0].code).toBe("93358");
    expect(proposed[0].unitPrice).toBe("45.5");

    const parsedBudget = await parseSpreadsheetBuffer(buf, "orcamento.xlsx");
    expect(parsedBudget.sheetNames).toEqual(["Proposta"]);
    expect(parsedBudget.sheets["Proposta"]).toHaveLength(2);

    const csv = new TextEncoder().encode("Categoria;Tipo;Pavimento;Area;Qtd\nParede;Alvenaria;Terreo;120,5;12");
    const qto = await parseQtoSpreadsheet(csv, "qto.csv");
    expect(qto.groups).toHaveLength(1);
    expect(qto.groups[0].typeName).toBe("Alvenaria");
  });
});
