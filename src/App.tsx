import React from "react";
import { AppProvider, useApp } from "./context/AppContext";
import { Layout } from "./components/Layout";
import { DashboardView } from "./components/DashboardView";
import { BudgetsView } from "./components/BudgetsView";
import { PlanilhaView } from "./components/PlanilhaView";
import { BimImportView } from "./components/BimImportView";
import { ComposicoesView } from "./components/ComposicoesView";
import { BdiView } from "./components/BdiView";
import { EncargosView } from "./components/EncargosView";
import { CurvaAbcView } from "./components/CurvaAbcView";
import { CronogramaView } from "./components/CronogramaView";
import { MedicoesView } from "./components/MedicoesView";
import { GanttView } from "./components/GanttView";
import { RdoView } from "./components/RdoView";
import { ComprasView } from "./components/ComprasView";
import { FinanceiroView } from "./components/FinanceiroView";
import { BasesView } from "./components/BasesView";
import { RelatoriosView } from "./components/RelatoriosView";
import { EmpresaView } from "./components/EmpresaView";
import { ContaEquipeView } from "./components/ContaEquipeView";
import { PlanosView } from "./components/PlanosView";
import { AuditoriaView } from "./components/AuditoriaView";

const MainRouter: React.FC = () => {
  const { activeTab } = useApp();

  switch (activeTab) {
    case "dashboard":
      return <DashboardView />;
    case "orcamentos":
      return <BudgetsView />;
    case "planilha":
      return <PlanilhaView />;
    case "bim":
      return <BimImportView />;
    case "composicoes":
      return <ComposicoesView />;
    case "bdi":
      return <BdiView />;
    case "encargos":
      return <EncargosView />;
    case "curva-abc":
      return <CurvaAbcView />;
    case "cronograma":
      return <CronogramaView />;
    case "gantt":
      return <GanttView />;
    case "medicoes":
      return <MedicoesView />;
    case "rdo":
      return <RdoView />;
    case "compras":
      return <ComprasView />;
    case "financeiro":
      return <FinanceiroView />;
    case "bases":
      return <BasesView />;
    case "relatorios":
      return <RelatoriosView />;
    case "empresa":
      return <EmpresaView />;
    case "conta-equipe":
      return <ContaEquipeView />;
    case "planos":
      return <PlanosView />;
    case "auditoria":
      return <AuditoriaView />;
    default:
      return <DashboardView />;
  }
};

export default function App() {
  return (
    <AppProvider>
      <Layout>
        <MainRouter />
      </Layout>
    </AppProvider>
  );
}
