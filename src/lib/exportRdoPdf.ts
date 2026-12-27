import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Budget, CompanySettings, RdoEntry, WeatherCondition } from "../types";

const BRAND_RGB: [number, number, number] = [15, 23, 42];
const ACCENT_RGB: [number, number, number] = [37, 99, 235];
const LIGHT_BG: [number, number, number] = [241, 245, 249];

const WEATHER_LABELS: Record<WeatherCondition, string> = {
  SOL: "Sol / Bom",
  NUBLADO: "Nublado",
  CHUVA: "Chuva",
  IMPRATICAVEL: "Impraticável",
};

function drawRdoHeader(
  doc: jsPDF,
  budget: Budget,
  company: CompanySettings,
  subtitle: string
): number {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 12;
  let textStartX = margin;

  if (company.logoDataUrl && company.logoDataUrl.startsWith("data:image/")) {
    try {
      const imgType = company.logoDataUrl.includes("image/png") ? "PNG" : "JPEG";
      doc.addImage(company.logoDataUrl, imgType, margin, 9, 18, 12);
      textStartX = margin + 21;
    } catch {
      // ignore invalid image
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...BRAND_RGB);
  doc.text(company.razaoSocial || "OrçaObras Pro Engenharia", textStartX, 13);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `CNPJ: ${company.cnpj || "—"}  |  RT: ${company.responsavelTecnico || budget.responsavelTecnico || "—"} (${company.creaCau || budget.creaCau || "—"})`,
    textStartX,
    17.5
  );
  doc.text(`Obra: ${budget.name}  |  Cliente: ${budget.client || "—"}`, textStartX, 21.5);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...ACCENT_RGB);
  doc.text(subtitle, pageW - margin, 13, { align: "right" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Emissão: ${new Date().toLocaleDateString("pt-BR")}`, pageW - margin, 18, { align: "right" });

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.line(margin, 24.5, pageW - margin, 24.5);

  return 29;
}

export function exportRdoToPdf(
  budget: Budget,
  company: CompanySettings,
  entries: RdoEntry[],
  fileLabel?: string
): void {
  if (entries.length === 0) return;

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const stageMap = new Map(budget.stages.map((s) => [s.id, s.name]));
  const margin = 12;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  entries.forEach((rdo, idx) => {
    if (idx > 0) doc.addPage();
    let y = drawRdoHeader(
      doc,
      budget,
      company,
      `RDO Nº ${String(rdo.number).padStart(3, "0")} — ${rdo.date.split("-").reverse().join("/")}`
    );

    // Weather & Status bar
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: "grid",
      headStyles: { fillColor: BRAND_RGB, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      head: [["Clima Manhã", "Clima Tarde", "Clima Noite", "Status RDO"]],
      body: [[
        WEATHER_LABELS[rdo.weatherMorning],
        WEATHER_LABELS[rdo.weatherAfternoon],
        WEATHER_LABELS[rdo.weatherNight],
        rdo.status === "ASSINADO" ? "ASSINADO" : "RASCUNHO",
      ]],
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;

    // Workforce
    const totalOwn = rdo.workforce.reduce((s, w) => s + w.ownCount, 0);
    const totalOut = rdo.workforce.reduce((s, w) => s + w.outsourcedCount, 0);
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: "striped",
      headStyles: { fillColor: ACCENT_RGB, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      head: [["Efetivo de Mão de Obra (Função)", "Própria", "Terceirizada", "Total"]],
      body: [
        ...rdo.workforce.map((w) => [
          w.role,
          String(w.ownCount),
          String(w.outsourcedCount),
          String(w.ownCount + w.outsourcedCount),
        ]),
        ["TOTAL EFETIVO EM OBRA", String(totalOwn), String(totalOut), String(totalOwn + totalOut)],
      ],
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;

    // Equipment
    if (rdo.equipment.length > 0) {
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        theme: "striped",
        headStyles: { fillColor: [51, 65, 85], fontSize: 8 },
        bodyStyles: { fontSize: 8 },
        head: [["Equipamento / Maquinário", "Quantidade", "Situação"]],
        body: rdo.equipment.map((e) => [e.name, String(e.quantity), e.status]),
      });
      y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
    }

    // Activities
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: "grid",
      headStyles: { fillColor: BRAND_RGB, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      head: [["Etapa EAP", "Atividades Executadas", "Avanço / Observação"]],
      body:
        rdo.activities.length > 0
          ? rdo.activities.map((a) => [
              a.stageId ? stageMap.get(a.stageId) ?? "—" : "Geral",
              a.description,
              a.progressNote || "—",
            ])
          : [["—", "Nenhuma atividade registrada.", "—"]],
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;

    // Occurrences & Inspection
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: "grid",
      headStyles: { fillColor: LIGHT_BG, textColor: BRAND_RGB, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      head: [["Ocorrências / Impedimentos", "Observações da Fiscalização"]],
      body: [[
        rdo.occurrences || "Sem ocorrências registradas.",
        rdo.inspectionNotes || "Sem anotações da fiscalização.",
      ]],
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

    // Photos (2 per row)
    const validPhotos = rdo.photos.filter(
      (p) => p.dataUrl.startsWith("data:image/jpeg") || p.dataUrl.startsWith("data:image/png")
    );
    if (validPhotos.length > 0) {
      if (y > pageH - 60) {
        doc.addPage();
        y = drawRdoHeader(doc, budget, company, `RDO Nº ${String(rdo.number).padStart(3, "0")} — Registro Fotográfico`);
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(...BRAND_RGB);
      doc.text("Registro Fotográfico", margin, y);
      y += 4;

      const boxW = (pageW - margin * 2 - 6) / 2;
      const boxH = 44;
      validPhotos.forEach((p, pIdx) => {
        const col = pIdx % 2;
        if (col === 0 && pIdx > 0) {
          y += boxH + 10;
          if (y + boxH > pageH - 22) {
            doc.addPage();
            y = drawRdoHeader(doc, budget, company, `RDO Nº ${String(rdo.number).padStart(3, "0")} — Registro Fotográfico`);
          }
        }
        const x = margin + col * (boxW + 6);
        try {
          const imgType = p.dataUrl.includes("image/png") ? "PNG" : "JPEG";
          doc.setDrawColor(203, 213, 225);
          doc.rect(x, y, boxW, boxH);
          doc.addImage(p.dataUrl, imgType, x + 1, y + 1, boxW - 2, boxH - 8);
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7.5);
          doc.setTextColor(51, 65, 85);
          doc.text((p.caption || "Foto de obra").slice(0, 52), x + 2, y + boxH - 2);
        } catch {
          // ignore malformed photo
        }
      });
      y += boxH + 10;
    }

    // Signatures
    const sigY = Math.min(pageH - 22, Math.max(y + 8, pageH - 30));
    doc.setDrawColor(148, 163, 184);
    doc.line(margin, sigY, margin + 75, sigY);
    doc.line(pageW - margin - 75, sigY, pageW - margin, sigY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`Engenheiro Responsável (${company.responsavelTecnico || budget.responsavelTecnico || "RT"})`, margin, sigY + 4);
    doc.text("Fiscalização / Contratante", pageW - margin - 75, sigY + 4);
  });

  // Page numbering
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Página ${i} de ${totalPages}`, pageW - margin, pageH - 7, { align: "right" });
    doc.text("OrçaObras Pro — Diário de Obra (RDO)", margin, pageH - 7);
  }

  const slug = (fileLabel || budget.name || "rdo")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  doc.save(`rdo-${slug}.pdf`);
}
