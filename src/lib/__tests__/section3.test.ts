import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import initSqlJs from "sql.js";
import type { BaseImportProgress, PriceBaseDataset } from "../../types";
import {
  buildDatasetIdentity,
  computeFileSha256,
  exportImportReportCsv,
  exportImportReportJson,
  formatDatasetSummaryLabel,
  getDatasetKey,
  importBaseUniversal,
} from "../universalBaseImporter";
import { runBaseImport } from "../baseImportRunner";
import { compareReferences, listReferenceSnapshots } from "../referenceHistory";

describe("Seção 3.1 — Importador Universal (5 formatos: XLSX, CSV, XML, JSON, SQLite)", () => {
  it("importa arquivo XLSX real com abas de Insumos, Composições e Analítico", async () => {
    const wb = XLSX.utils.book_new();
    const insumosSheet = XLSX.utils.json_to_sheet([
      {
        Codigo: "1379",
        Descricao: "CIMENTO PORTLAND CP II-32",
        Unidade: "KG",
        Categoria: "MATERIAL",
        Preco: "0,87",
      },
      {
        Codigo: "370",
        Descricao: "AREIA MEDIA",
        Unidade: "M3",
        Categoria: "MATERIAL",
        Preco: "115,50",
      },
    ]);
    const compsSheet = XLSX.utils.json_to_sheet([
      {
        Codigo: "88309",
        Descricao: "PEDREIRO COM ENCARGOS COMPLEMENTARES",
        Unidade: "H",
        Categoria: "SERVICO",
        Preco: "29,45",
      },
    ]);
    const analiticoSheet = XLSX.utils.json_to_sheet([
      {
        composition_code: "88309",
        sequence_no: 1,
        item_type: "INSUMO",
        item_code: "1379",
        description: "CIMENTO PORTLAND CP II-32",
        unit: "KG",
        coefficient: "2.5",
      },
    ]);
    XLSX.utils.book_append_sheet(wb, insumosSheet, "Insumos");
    XLSX.utils.book_append_sheet(wb, compsSheet, "Composicoes");
    XLSX.utils.book_append_sheet(wb, analiticoSheet, "Analitico");

    const rawArray = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const bytes = new Uint8Array(rawArray);

    const res = await importBaseUniversal({
      fileName: "sinapi_pi_2026_01.xlsx",
      bytes,
      options: {
        sourceKey: "SINAPI",
        uf: "PI",
        referenceCode: "01/2026",
        regime: "DESONERADA",
        originType: "OFFICIAL",
      },
    });

    expect(res.status).toBe("DONE");
    if (res.status !== "DONE") return;
    expect(res.report.source_format).toBe("XLSX");
    expect(res.dataset.items).toHaveLength(2);
    expect(res.dataset.compositions).toHaveLength(1);
    expect(res.dataset.composition_items).toHaveLength(1);
    expect(res.dataset.item_prices[0].unit_price).toBe("0.87");
    expect(res.dataset.item_prices[1].unit_price).toBe("115.50");
    expect(res.dataset.origin_type).toBe("OFFICIAL");
    expect(res.dataset.file_sha256).toHaveLength(64);
  });

  it("importa arquivo CSV com BOM UTF-8, delimitador ponto-e-vírgula e decimais PT-BR", async () => {
    const csvText = [
      "\uFEFFCodigo;Descricao;Unidade;Tipo;Categoria;Preco",
      "1001;ACO CA-50 10MM;KG;INSUMO;MATERIAL;7,45",
      "1002;BRITA N 1;M3;INSUMO;MATERIAL;135,90",
      "9001;CONCRETO FCK 25MPA;M3;COMPOSICAO;SERVICO;1.234,56",
    ].join("\n");
    const bytes = new TextEncoder().encode(csvText);

    const res = await importBaseUniversal({
      fileName: "seinfra_ce_028.csv",
      bytes,
      options: {
        sourceKey: "SEINFRA",
        uf: "CE",
        referenceCode: "028",
        regime: "CONFORME_PUBLICACAO",
      },
    });

    expect(res.status).toBe("DONE");
    if (res.status !== "DONE") return;
    expect(res.report.source_format).toBe("CSV");
    expect(res.dataset.items).toHaveLength(2);
    expect(res.dataset.compositions).toHaveLength(1);
    expect(res.dataset.composition_prices[0].base_unit_cost).toBe("1234.56");
    expect(res.dataset.label).toBe("SEINFRA | CE | 028 | Conforme publicação");
  });

  it("importa arquivo XML com Insumos, Composições e itens analíticos", async () => {
    const xmlText = `<?xml version="1.0" encoding="UTF-8"?>
<Base source_key="ORSE" uf="SE" referencia="02/2026" regime="CONFORME_PUBLICACAO">
  <Insumos>
    <Insumo codigo="I01" descricao="TIJOLO CERAMICO 8 FUROS" unidade="UN" categoria="MATERIAL" preco="0,95" />
    <Insumo codigo="I02" descricao="CAL HIDRATADA" unidade="KG" categoria="MATERIAL" preco="1,20" />
  </Insumos>
  <Composicoes>
    <Composicao codigo="C01" descricao="ALVENARIA DE VEDACAO" unidade="M2" categoria="SERVICO" preco="78,40">
      <Analitico>
        <Item item_code="I01" item_type="INSUMO" descricao="TIJOLO CERAMICO 8 FUROS" unidade="UN" coeficiente="25" />
      </Analitico>
    </Composicao>
  </Composicoes>
</Base>`;
    const bytes = new TextEncoder().encode(xmlText);

    const res = await importBaseUniversal({
      fileName: "orse_se_2026_02.xml",
      bytes,
    });

    expect(res.status).toBe("DONE");
    if (res.status !== "DONE") return;
    expect(res.report.source_format).toBe("XML");
    expect(res.dataset.source_key).toBe("orse");
    expect(res.dataset.uf).toBe("SE");
    expect(res.dataset.reference_code).toBe("02/2026");
    expect(res.dataset.items).toHaveLength(2);
    expect(res.dataset.compositions).toHaveLength(1);
    expect(res.dataset.composition_items).toHaveLength(1);
    expect(res.dataset.composition_items[0].coefficient).toBe("25");
  });

  it("importa arquivo JSON (schema plano e schema nativo PriceBaseDataset)", async () => {
    const jsonPayload = {
      source_key: "sicro",
      uf: "BA",
      reference_code: "2026-01",
      regime: "SEM_DESONERACAO",
      items: [
        { code: "M001", description: "CAP 50/70", unit: "T", category: "MATERIAL", unit_price: "4850.00" },
      ],
      compositions: [
        { code: "S001", description: "CBUQ FAIXA C", unit: "T", category: "SERVICO", base_unit_cost: "540.25" },
      ],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(jsonPayload));

    const res = await importBaseUniversal({
      fileName: "sicro_ba_2026_01.json",
      bytes,
    });

    expect(res.status).toBe("DONE");
    if (res.status !== "DONE") return;
    expect(res.report.source_format).toBe("JSON");
    expect(res.dataset.items).toHaveLength(1);
    expect(res.dataset.compositions).toHaveLength(1);
    expect(res.dataset.item_prices[0].unit_price).toBe("4850.00");
    expect(res.dataset.composition_prices[0].base_unit_cost).toBe("540.25");
  });

  it("importa banco SQLite real (.sqlite) no padrão extrator-multi-bases", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(`
      CREATE TABLE base_metadata (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE base_references (
        reference_key TEXT, reference_code TEXT, region TEXT, regime TEXT,
        published_at TEXT, imported_at TEXT, status TEXT
      );
      CREATE TABLE items (
        reference_key TEXT, code TEXT, description TEXT, unit TEXT, category TEXT
      );
      CREATE TABLE item_prices (
        reference_key TEXT, code TEXT, region TEXT, regime TEXT, unit_price TEXT, price_status TEXT
      );
      CREATE TABLE compositions (
        reference_key TEXT, code TEXT, description TEXT, unit TEXT, category TEXT
      );
      CREATE TABLE composition_prices (
        reference_key TEXT, code TEXT, region TEXT, regime TEXT, base_unit_cost TEXT, price_status TEXT
      );
      CREATE TABLE composition_items (
        reference_key TEXT, composition_code TEXT, sequence_no INTEGER,
        item_type TEXT, item_code TEXT, description TEXT, unit TEXT, coefficient TEXT, situation TEXT
      );
      INSERT INTO base_metadata VALUES ('source_key', 'sinapi'), ('label', 'SINAPI Oficial SQLite');
      INSERT INTO base_references VALUES ('2026-11|CE|SEM_DESONERACAO', '2026-11', 'CE', 'SEM_DESONERACAO', '2026-11-01', '2026-11-15T10:00:00Z', 'OFFICIAL');
      INSERT INTO items VALUES ('2026-11|CE|SEM_DESONERACAO', '1379', 'CIMENTO PORTLAND CP II-32', 'KG', 'MATERIAL');
      INSERT INTO item_prices VALUES ('2026-11|CE|SEM_DESONERACAO', '1379', 'CE', 'SEM_DESONERACAO', '0.87', 'AVAILABLE');
      INSERT INTO compositions VALUES ('2026-11|CE|SEM_DESONERACAO', '88309', 'PEDREIRO COM ENCARGOS', 'H', 'SERVICO');
      INSERT INTO composition_prices VALUES ('2026-11|CE|SEM_DESONERACAO', '88309', 'CE', 'SEM_DESONERACAO', '29.10', 'AVAILABLE');
      INSERT INTO composition_items VALUES ('2026-11|CE|SEM_DESONERACAO', '88309', 1, 'INSUMO', '1379', 'CIMENTO PORTLAND CP II-32', 'KG', '1.25', NULL);
    `);
    const sqliteBytes = db.export();
    db.close();

    const res = await runBaseImport({
      fileName: "sinapi_2026_11_ce.sqlite",
      bytes: sqliteBytes,
      options: { originType: "OFFICIAL" },
    });

    expect(res.status).toBe("DONE");
    if (res.status !== "DONE") return;
    expect(res.report.source_format).toBe("SQLITE");
    expect(res.dataset.isImportedSqlite).toBe(true);
    expect(res.dataset.items).toHaveLength(1);
    expect(res.dataset.compositions).toHaveLength(1);
    expect(res.dataset.composition_items).toHaveLength(1);
    expect(res.dataset.item_prices[0].unit_price).toBe("0.87");
  });
});

describe("Seção 3.2 — Separação Completa por (Base, UF, Referência, Regime)", () => {
  it("gera datasetKeys únicos sem sobrescrever regimes, UFs ou referências distintas", () => {
    const id1 = buildDatasetIdentity({
      source_key: "SINAPI",
      uf: "PI",
      reference_code: "01/2026",
      regime: "Desonerado",
    });
    const id2 = buildDatasetIdentity({
      source_key: "SINAPI",
      uf: "PI",
      reference_code: "01/2026",
      regime: "Não desonerado",
    });
    const id3 = buildDatasetIdentity({
      source_key: "SEINFRA",
      uf: "CE",
      reference_code: "028",
      regime: "Conforme publicação",
    });
    const id4 = buildDatasetIdentity({
      source_key: "ORSE",
      uf: "SE",
      reference_code: "Referência importada",
      regime: "Conforme publicação",
    });

    const keys = new Set([id1.datasetKey, id2.datasetKey, id3.datasetKey, id4.datasetKey]);
    expect(keys.size).toBe(4);
    expect(formatDatasetSummaryLabel(id1)).toBe("SINAPI | PI | 01/2026 | Desonerado");
    expect(formatDatasetSummaryLabel(id2)).toBe("SINAPI | PI | 01/2026 | Não desonerado");
    expect(formatDatasetSummaryLabel(id3)).toBe("SEINFRA | CE | 028 | Conforme publicação");
    expect(formatDatasetSummaryLabel(id4)).toBe("ORSE | SE | Referência importada | Conforme publicação");
  });
});

describe("Seção 3.3 — Lotes, Progresso, Cancelamento, Retomada, Duplicidades, Erros e SHA-256", () => {
  it("processa em lotes, cancela via AbortSignal e retoma do checkpoint com resultado idêntico", async () => {
    const rows = ["Codigo;Descricao;Unidade;Preco"];
    for (let i = 1; i <= 120; i++) {
      rows.push(`ITEM-${i};INSUMO TESTE ${i};UN;${(i * 1.5).toFixed(2)}`);
    }
    const bytes = new TextEncoder().encode(rows.join("\n"));

    const controller = new AbortController();
    const stagesSeen: string[] = [];

    const cancelled = await importBaseUniversal({
      fileName: "lote_grande.csv",
      bytes,
      options: { sourceKey: "SINAPI", uf: "CE", referenceCode: "2026-11", batchSize: 25 },
      signal: controller.signal,
      onProgress: (p: BaseImportProgress) => {
        stagesSeen.push(p.stage);
        // Cancel right after batch 2 finishes (50/120 processed)
        if (p.batchIndex === 2 && !controller.signal.aborted) {
          controller.abort();
        }
      },
    });

    expect(cancelled.status).toBe("CANCELLED");
    if (cancelled.status !== "CANCELLED") return;
    expect(cancelled.checkpoint.nextBatchIndex).toBe(2);
    expect(cancelled.checkpoint.processed).toBe(50);
    expect(cancelled.checkpoint.expected).toBe(120);
    expect(stagesSeen).toContain("HASHING");
    expect(stagesSeen).toContain("PARSING");
    expect(stagesSeen).toContain("VALIDATING");
    expect(stagesSeen).toContain("CANCELLED");

    // Resume from checkpoint
    const resumedStages: string[] = [];
    const resumed = await importBaseUniversal({
      fileName: "lote_grande.csv",
      bytes,
      options: { sourceKey: "SINAPI", uf: "CE", referenceCode: "2026-11", batchSize: 25 },
      resumeState: cancelled.resumeState,
      onProgress: (p) => resumedStages.push(p.stage),
    });

    expect(resumed.status).toBe("DONE");
    if (resumed.status !== "DONE") return;
    expect(resumed.report.expected_records).toBe(120);
    expect(resumed.report.imported_records).toBe(120);
    expect(resumed.dataset.items).toHaveLength(120);
    expect(resumedStages).toContain("COMMITTING");
    expect(resumedStages).toContain("DONE");
  });

  it("detecta duplicidades, valida erros por linha, calcula SHA-256 e exporta relatório JSON/CSV", async () => {
    const csv = [
      "Codigo;Descricao;Unidade;Preco",
      "100;CIMENTO;KG;1,00",
      "100;CIMENTO DUPLICADO;KG;1,05",
      ";SEM CODIGO;UN;10,00",
      "200;;UN;15,00",
      "300;PRECO NEGATIVO;UN;-5,00",
      "400;PRECO INVALIDO;UN;abc",
      "500;AREIA;M3;95,00",
    ].join("\n");
    const bytes = new TextEncoder().encode(csv);
    const sha = await computeFileSha256(bytes);

    const res = await importBaseUniversal({
      fileName: "erros_e_duplicados.csv",
      bytes,
      options: {
        sourceKey: "ORSE",
        uf: "SE",
        referenceCode: "03/2026",
        existingHashes: [sha],
      },
    });

    expect(res.status).toBe("DONE");
    if (res.status !== "DONE") return;
    expect(res.report.file_sha256).toBe(sha);
    expect(res.report.identical_file_detected).toBe(true);
    expect(res.report.expected_records).toBe(7);
    expect(res.report.imported_records).toBe(2); // 100 and 500
    expect(res.report.duplicate_count).toBe(1); // second 100
    expect(res.report.error_count).toBe(4); // missing code, missing desc, negative, invalid NaN
    expect(res.report.errors.map((e) => e.field)).toEqual([
      "code",
      "description",
      "unit_price",
      "unit_price",
    ]);

    const jsonOut = exportImportReportJson(res.report);
    const csvOut = exportImportReportCsv(res.report);
    expect(JSON.parse(jsonOut).error_count).toBe(4);
    expect(csvOut.split("\n")).toHaveLength(5); // header + 4 errors
  });
});

describe("Seção 3.4 — Histórico de Referências e Comparador de Evolução de Preços", () => {
  it("preserva múltiplas competências e calcula altas, quedas, novos, removidos e média %", async () => {
    const csvOct = [
      "Codigo;Descricao;Unidade;Tipo;Preco",
      "1379;CIMENTO CP II;KG;INSUMO;1,00",
      "370;AREIA MEDIA;M3;INSUMO;100,00",
      "999;ITEM ANTIGO REMOVIDO;UN;INSUMO;50,00",
      "88309;PEDREIRO;H;COMPOSICAO;25,00",
    ].join("\n");
    const csvNov = [
      "Codigo;Descricao;Unidade;Tipo;Preco",
      "1379;CIMENTO CP II;KG;INSUMO;1,20", // +20%
      "370;AREIA MEDIA;M3;INSUMO;90,00", // -10%
      "777;ITEM NOVO ADICIONADO;UN;INSUMO;40,00",
      "88309;PEDREIRO;H;COMPOSICAO;25,00", // 0%
    ].join("\n");

    const rOct = await importBaseUniversal({
      fileName: "sinapi_2026_10.csv",
      bytes: new TextEncoder().encode(csvOct),
      options: { sourceKey: "SINAPI", uf: "CE", referenceCode: "2026-10", regime: "SEM_DESONERACAO" },
    });
    const rNov = await importBaseUniversal({
      fileName: "sinapi_2026_11.csv",
      bytes: new TextEncoder().encode(csvNov),
      options: { sourceKey: "SINAPI", uf: "CE", referenceCode: "2026-11", regime: "SEM_DESONERACAO" },
    });

    expect(rOct.status).toBe("DONE");
    expect(rNov.status).toBe("DONE");
    if (rOct.status !== "DONE" || rNov.status !== "DONE") return;

    const dsOct: PriceBaseDataset = rOct.dataset;
    const dsNov: PriceBaseDataset = rNov.dataset;

    // Different datasetKeys -> both kept in history
    expect(getDatasetKey(dsOct)).not.toBe(getDatasetKey(dsNov));
    const snapshots = listReferenceSnapshots([dsOct, dsNov]);
    expect(snapshots).toHaveLength(2);

    const cmp = compareReferences(dsOct, dsNov, { region: "CE", regime: "SEM_DESONERACAO" });
    expect(cmp.commonCount).toBe(3); // 1379, 370, 88309
    expect(cmp.newCount).toBe(1); // 777
    expect(cmp.removedCount).toBe(1); // 999
    expect(cmp.increasedCount).toBe(1); // 1379 (+20%)
    expect(cmp.decreasedCount).toBe(1); // 370 (-10%)
    expect(cmp.unchangedCount).toBe(1); // 88309 (0%)
    // Average of (+20, -10, 0) = +3.33%
    expect(cmp.averagePctChange).toBe(3.33);
    expect(cmp.topIncreases[0].code).toBe("1379");
    expect(cmp.topIncreases[0].pctDelta).toBe(20);
    expect(cmp.topIncreases[0].absDelta).toBe(0.2);
    expect(cmp.topDecreases[0].code).toBe("370");
    expect(cmp.topDecreases[0].pctDelta).toBe(-10);
    expect(cmp.newItems[0].code).toBe("777");
    expect(cmp.removedItems[0].code).toBe("999");

    // Filter by kind = COMPOSICAO
    const cmpCompOnly = compareReferences(dsOct, dsNov, { kind: "COMPOSICAO" });
    expect(cmpCompOnly.commonCount).toBe(1);
    expect(cmpCompOnly.rows[0].code).toBe("88309");
  });
});
