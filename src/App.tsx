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
import { BasesView } from "./components/BasesView";
import { RelatoriosView } from "./components/RelatoriosView";
import { EmpresaView } from "./components/EmpresaView";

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
    case "medicoes":
      return <MedicoesView />;
    case "bases":
      return <BasesView />;
    case "relatorios":
      return <RelatoriosView />;
    case "empresa":
      return <EmpresaView />;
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
