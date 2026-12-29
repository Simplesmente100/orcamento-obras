import ExcelJS from "exceljs";
import type { WebIfcParseResult } from "./webIfcEngine";

export async function buildBimQtoWorkbook(result: WebIfcParseResult): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const wsSummary = wb.addWorksheet("Quantitativos_Grupos");
  wsSummary.columns = [
    { header: "Classe IFC", key: "ifcClass", width: 22 },
    { header: "Categoria", key: "categoryLabel", width: 24 },
    { header: "Pavimento", key: "storeyName", width: 20 },
    { header: "Tipo / Objeto", key: "objectType", width: 26 },
    { header: "Material", key: "material", width: 24 },
    { header: "Qtd. Elementos", key: "elementCount", width: 15 },
    { header: "Área (m²)", key: "totalAreaM2", width: 14 },
    { header: "Volume (m³)", key: "totalVolumeM3", width: 14 },
    { header: "Comprimento (m)", key: "totalLengthM", width: 16 },
    { header: "Sem Quantidade", key: "missingQuantityCount", width: 16 },
    { header: "GUIDs", key: "guids", width: 42 },
  ];
  wsSummary.getRow(1).font = { bold: true };
  for (const g of result.groups) {
    wsSummary.addRow({
      ifcClass: g.ifcClass,
      categoryLabel: g.categoryLabel,
      storeyName: g.storeyName,
      objectType: g.objectType,
      material: g.material,
      elementCount: g.elementCount,
      totalAreaM2: Number(g.totalAreaM2),
      totalVolumeM3: Number(g.totalVolumeM3),
      totalLengthM: Number(g.totalLengthM),
      missingQuantityCount: g.missingQuantityCount,
      guids: g.guids.join(", "),
    });
  }

  const wsDetail = wb.addWorksheet("Elementos_GUID");
  wsDetail.columns = [
    { header: "GUID (GlobalId)", key: "globalId", width: 28 },
    { header: "Classe IFC", key: "ifcClass", width: 20 },
    { header: "Nome", key: "name", width: 26 },
    { header: "Pavimento", key: "storeyName", width: 18 },
    { header: "Tipo", key: "objectType", width: 22 },
    { header: "Material", key: "material", width: 22 },
    { header: "Área (m²)", key: "areaM2", width: 12 },
    { header: "Volume (m³)", key: "volumeM3", width: 12 },
    { header: "Comprimento (m)", key: "lengthM", width: 15 },
    { header: "Qto Set", key: "quantitySetName", width: 24 },
    { header: "Status Quantidade", key: "status", width: 18 },
  ];
  wsDetail.getRow(1).font = { bold: true };
  for (const el of result.elements) {
    wsDetail.addRow({
      globalId: el.globalId,
      ifcClass: el.ifcClass,
      name: el.name,
      storeyName: el.storeyName,
      objectType: el.objectType,
      material: el.material,
      areaM2: Number(el.areaM2),
      volumeM3: Number(el.volumeM3),
      lengthM: Number(el.lengthM),
      quantitySetName: el.quantitySetName ?? "-",
      status: el.hasQuantities ? "OK" : "sem quantidade",
    });
  }
  return wb;
}

export async function exportBimQtoToExcel(result: WebIfcParseResult): Promise<void> {
  const wb = await buildBimQtoWorkbook(result);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "QTO_BIM_" + result.projectName.replace(/[^a-zA-Z0-9_-]+/g, "_") + ".xlsx";
  a.click();
  URL.revokeObjectURL(url);
}