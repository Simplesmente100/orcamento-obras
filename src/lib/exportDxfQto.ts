import ExcelJS from "exceljs";
import type { DxfParseResult } from "./dxfEngine";

export async function buildDxfQtoWorkbook(result: DxfParseResult): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const wsLayers = wb.addWorksheet("Camadas_DXF");
  wsLayers.columns = [
    { header: "Camada", key: "layer", width: 24 },
    { header: "Entidades", key: "entityCount", width: 12 },
    { header: "Linhas", key: "lineCount", width: 10 },
    { header: "Polilinhas", key: "polylineCount", width: 12 },
    { header: "Fechadas", key: "closedPolylineCount", width: 12 },
    { header: "Arcos", key: "arcCount", width: 10 },
    { header: "Círculos", key: "circleCount", width: 10 },
    { header: "Blocos", key: "insertCount", width: 10 },
    { header: "Comprimento (m)", key: "totalLengthM", width: 16 },
    { header: "Área (m²)", key: "totalAreaM2", width: 14 },
  ];
  wsLayers.getRow(1).font = { bold: true };
  for (const l of result.layers) {
    wsLayers.addRow({
      ...l,
      totalLengthM: Number(l.totalLengthM),
      totalAreaM2: Number(l.totalAreaM2),
    });
  }

  const wsBlocks = wb.addWorksheet("Blocos_DXF");
  wsBlocks.columns = [
    { header: "Nome do Bloco", key: "blockName", width: 28 },
    { header: "Camada", key: "layer", width: 24 },
    { header: "Quantidade (un)", key: "count", width: 16 },
  ];
  wsBlocks.getRow(1).font = { bold: true };
  for (const b of result.blocks) {
    wsBlocks.addRow(b);
  }
  return wb;
}

export async function exportDxfQtoToExcel(result: DxfParseResult): Promise<void> {
  const wb = await buildDxfQtoWorkbook(result);
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "QTO_CAD_" + result.fileName.replace(/\.dxf$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "_") + ".xlsx";
  a.click();
  URL.revokeObjectURL(url);
}