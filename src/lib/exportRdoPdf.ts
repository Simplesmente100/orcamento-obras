import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { Budget, CompanySettings, RdoEntry } from "../types";
import { loadRdoPhotoFromIdb } from "./rdoPhotoStore";

const WEATHER_LABEL: Record<string, string> = {
  SOL: "Sol / Bom",
  NUBLADO: "Nublado",
  CHUVA: "Chuva",
  IMPRATICAVEL: "Impraticável",
};

const WORK_COND_LABEL: Record<string, string> = {
  NORMAL: "Normal",
  PARCIAL: "Parcial",
  PARALISADA: "Paralisada",
};

export async function buildRdoPdfDoc(
  budget: Budget,
  rdo: RdoEntry,
  company?: CompanySettings
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();

  doc.setFillColor(29, 78, 216);
  doc.rect(0, 0, pageWidth, 24, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.text("RELATÓRIO DIÁRIO DE OBRA (RDO) Nº " + rdo.number, 14, 11);
  doc.setFontSize(9);
  const formattedDate = /^\d{4}-\d{2}-\d{2}$/.test(rdo.date)
    ? rdo.date.split("-").reverse().join("/")
    : rdo.date;
  const statusLabel = rdo.status === "ASSINADO" ? "Assinado" : "Rascunho";
  doc.text((company?.razaoSocial || "OrçaObras Pro") + " • Data: " + formattedDate + " • Status: " + statusLabel, 14, 18);

  doc.setTextColor(15, 23, 42);
  let y = 31;
  doc.setFontSize(9.5);
  doc.text("Obra: " + budget.name + " (" + budget.city + "/" + budget.uf + ")", 14, y); y += 5;
  doc.text("Cliente: " + (budget.client || "-") + " | RT: " + (budget.responsavelTecnico || "-") + " (" + (budget.creaCau || "-") + ")", 14, y); y += 5;
  doc.text(
    "Clima — Manhã: " + (WEATHER_LABEL[rdo.weatherMorning] || rdo.weatherMorning) +
      " | Tarde: " + (WEATHER_LABEL[rdo.weatherAfternoon] || rdo.weatherAfternoon) +
      " | Condição de Trabalho: " + (WORK_COND_LABEL[rdo.workCondition || "NORMAL"] || "Normal"),
    14, y
  );
  y += 5;

  if (rdo.location) {
    doc.setDrawColor(148, 163, 184);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, pageWidth - 28, 11, 2, 2, "FD");
    doc.setFontSize(8.5);
    doc.text(
      "Localização (" + (rdo.location.source || "GPS") + "): Lat " + rdo.location.lat.toFixed(6) +
        ", Lng " + rdo.location.lng.toFixed(6) +
        (rdo.location.address ? " — " + rdo.location.address : ""),
      17, y + 6.5
    );
    y += 15;
  } else {
    y += 2;
  }

  // Equipes
  if (rdo.workforce.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [["Função / Equipe", "Próprios", "Terceirizados", "Horas", "Total Pessoas"]],
      body: rdo.workforce.map((w) => [
        w.role, String(w.ownCount), String(w.outsourcedCount), String(w.hours ?? 8) + "h", String(w.ownCount + w.outsourcedCount),
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [30, 64, 175] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y) + 5;
  }

  // Equipamentos
  if (rdo.equipment.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [["Equipamento", "Quantidade", "Status"]],
      body: rdo.equipment.map((eq) => [eq.name, String(eq.quantity), eq.status]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [51, 65, 85] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y) + 5;
  }

  // Serviços Executados (U-039: ignorar linhas em branco ao exportar PDF)
  const validActivities = rdo.activities.filter((a) => (a.description || "").trim().length > 0);
  if (validActivities.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [["Serviço Executado", "% do Dia", "Observação / Avanço"]],
      body: validActivities.map((a) => [
        a.description.trim(),
        a.percentDay ? String(a.percentDay).replace(".", ",") + "%" : "-",
        a.progressNote || "-",
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [15, 118, 110] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y) + 5;
  }

  // Ocorrências estruturadas + texto
  if ((rdo.structuredOccurrences ?? []).length > 0) {
    autoTable(doc, {
      startY: y,
      head: [["Tipo", "Gravidade", "Descrição da Ocorrência"]],
      body: (rdo.structuredOccurrences ?? []).map((o) => [o.type, o.severity, o.description]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [180, 83, 9] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y) + 5;
  }

  if (rdo.occurrences || rdo.inspectionNotes) {
    doc.setFontSize(8.5);
    if (rdo.occurrences) {
      doc.text("Ocorrências Gerais: " + rdo.occurrences.slice(0, 220), 14, y);
      y += 6;
    }
    if (rdo.inspectionNotes) {
      doc.text("Observações / Fiscalização: " + rdo.inspectionNotes.slice(0, 220), 14, y);
      y += 6;
    }
  }

  // Fotos (carregando do IndexedDB quando necessário)
  if (rdo.photos.length > 0) {
    if (y > 220) { doc.addPage(); y = 18; }
    doc.setFontSize(10);
    doc.text("Registro Fotográfico (" + rdo.photos.length + ")", 14, y);
    y += 4;
    let col = 0;
    for (const photo of rdo.photos) {
      const src = photo.dataUrl || (await loadRdoPhotoFromIdb(photo.id)) || photo.thumbnailDataUrl || "";
      if (!src || !src.startsWith("data:image/")) continue;
      const x = col === 0 ? 14 : 108;
      if (y > 235) { doc.addPage(); y = 18; col = 0; }
      try {
        const fmt = src.includes("image/png") ? "PNG" : "JPEG";
        doc.addImage(src, fmt, x, y, 86, 52);
      } catch {
        // ignore malformed image data in tests
      }
      doc.setFontSize(7.5);
      doc.text((photo.caption || "Foto").slice(0, 48), x, y + 56);
      if (col === 1) { col = 0; y += 62; } else { col = 1; }
    }
    if (col === 1) y += 62;
  }

  // Assinatura / Aprovação
  if (y > 255) { doc.addPage(); y = 20; }
  y += 6;
  doc.setDrawColor(100, 116, 139);
  doc.line(14, y + 10, 95, y + 10);
  doc.line(115, y + 10, 196, y + 10);
  doc.setFontSize(8);
  doc.text("Responsável Técnico: " + (rdo.approvedBy || budget.responsavelTecnico || "__________________"), 14, y + 15);
  doc.text("Fiscalização / Contratante" + (rdo.approvedAt ? " • Aprovado em " + rdo.approvedAt.slice(0, 10) : ""), 115, y + 15);

  return doc;
}

export async function exportRdoToPdf(
  budget: Budget,
  rdo: RdoEntry,
  company?: CompanySettings
): Promise<void> {
  const doc = await buildRdoPdfDoc(budget, rdo, company);
  doc.save("RDO_" + rdo.number + "_" + rdo.date + ".pdf");
}