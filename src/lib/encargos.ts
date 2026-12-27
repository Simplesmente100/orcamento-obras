import type { EncargosConfig, EncargosItem, RegimeType } from "../types";
import { d, Decimal } from "./decimal";

export function createEncargosPreset(regime: RegimeType): EncargosConfig {
  const isDesonerada = regime === "DESONERADA";

  const items: EncargosItem[] = [
    // GRUPO A - Encargos Sociais Básicos
    { id: "a1", group: "A", code: "A1", description: "INSS (Previdência Social)", horista: isDesonerada ? "0.00" : "20.00", mensalista: isDesonerada ? "0.00" : "20.00" },
    { id: "a2", group: "A", code: "A2", description: "SESI", horista: "1.50", mensalista: "1.50" },
    { id: "a3", group: "A", code: "A3", description: "SENAI", horista: "1.00", mensalista: "1.00" },
    { id: "a4", group: "A", code: "A4", description: "INCRA", horista: "0.20", mensalista: "0.20" },
    { id: "a5", group: "A", code: "A5", description: "SEBRAE", horista: "0.60", mensalista: "0.60" },
    { id: "a6", group: "A", code: "A6", description: "Salário Educação", horista: "2.50", mensalista: "2.50" },
    { id: "a7", group: "A", code: "A7", description: "Seguro Contra Acidentes de Trabalho (RAT/SAT)", horista: "3.00", mensalista: "3.00" },
    { id: "a8", group: "A", code: "A8", description: "FGTS", horista: "8.00", mensalista: "8.00" },
    { id: "a9", group: "A", code: "A9", description: "SECONCI", horista: "0.00", mensalista: "0.00" },

    // GRUPO B - Encargos que recebem incidência de A
    { id: "b1", group: "B", code: "B1", description: "Repouso Semanal Remunerado (RSR)", horista: "17.90", mensalista: "0.00" },
    { id: "b2", group: "B", code: "B2", description: "Feriados", horista: "3.97", mensalista: "0.00" },
    { id: "b3", group: "B", code: "B3", description: "Auxílio-Enfermidade", horista: "0.86", mensalista: "0.67" },
    { id: "b4", group: "B", code: "B4", description: "13º Salário", horista: "10.97", mensalista: "8.33" },
    { id: "b5", group: "B", code: "B5", description: "Licença Paternidade", horista: "0.07", mensalista: "0.05" },
    { id: "b6", group: "B", code: "B6", description: "Faltas Justificadas", horista: "0.73", mensalista: "0.56" },
    { id: "b7", group: "B", code: "B7", description: "Dias de Chuvas", horista: "1.52", mensalista: "0.00" },
    { id: "b8", group: "B", code: "B8", description: "Auxílio Acidente de Trabalho", horista: "0.11", mensalista: "0.08" },
    { id: "b9", group: "B", code: "B9", description: "Férias Gozadas", horista: "9.85", mensalista: "7.59" },
    { id: "b10", group: "B", code: "B10", description: "Salário Maternidade", horista: "0.03", mensalista: "0.02" },

    // GRUPO C - Encargos que não recebem incidência de A
    { id: "c1", group: "C", code: "C1", description: "Aviso Prévio Indenizado", horista: "5.22", mensalista: "4.02" },
    { id: "c2", group: "C", code: "C2", description: "Aviso Prévio Trabalhado", horista: "0.12", mensalista: "0.09" },
    { id: "c3", group: "C", code: "C3", description: "Férias Indenizadas", horista: "4.24", mensalista: "3.27" },
    { id: "c4", group: "C", code: "C4", description: "Depósito Rescisão Sem Justa Causa (Multa FGTS)", horista: "3.64", mensalista: "2.81" },
    { id: "c5", group: "C", code: "C5", description: "Indenização Adicional", horista: "0.44", mensalista: "0.34" },

    // GRUPO D - Taxas de Reincidência
    { id: "d1", group: "D", code: "D1", description: "Reincidência de Grupo A sobre Grupo B", horista: isDesonerada ? "7.73" : "16.93", mensalista: isDesonerada ? "2.91" : "6.37" },
    { id: "d2", group: "D", code: "D2", description: "Reincidência de Grupo A sobre Aviso Prévio Trabalhado e Reincidência do FGTS sobre Aviso Prévio Indenizado", horista: isDesonerada ? "0.44" : "0.46", mensalista: isDesonerada ? "0.34" : "0.35" },
  ];

  return { regime, items };
}

export interface EncargosTotals {
  groupA: { horista: Decimal; mensalista: Decimal };
  groupB: { horista: Decimal; mensalista: Decimal };
  groupC: { horista: Decimal; mensalista: Decimal };
  groupD: { horista: Decimal; mensalista: Decimal };
  total: { horista: Decimal; mensalista: Decimal };
}

export function calculateEncargosTotals(config: EncargosConfig): EncargosTotals {
  const sumGroup = (g: "A" | "B" | "C" | "D") => {
    let horista = new Decimal(0);
    let mensalista = new Decimal(0);
    for (const item of config.items) {
      if (item.group === g) {
        horista = horista.plus(d(item.horista));
        mensalista = mensalista.plus(d(item.mensalista));
      }
    }
    return {
      horista: horista.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      mensalista: mensalista.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    };
  };

  const groupA = sumGroup("A");
  const groupB = sumGroup("B");
  const groupC = sumGroup("C");
  const groupD = sumGroup("D");

  return {
    groupA,
    groupB,
    groupC,
    groupD,
    total: {
      horista: groupA.horista.plus(groupB.horista).plus(groupC.horista).plus(groupD.horista),
      mensalista: groupA.mensalista.plus(groupB.mensalista).plus(groupC.mensalista).plus(groupD.mensalista),
    },
  };
}
