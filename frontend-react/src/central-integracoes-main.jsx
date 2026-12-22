// Ponto de entrada da Central de Integrações — ilha React sobre o Shell V3
// (Portal/vf-shell.js), escopo global. Dados: services/integracoes.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import CentralIntegracoesPage from "./pages/CentralIntegracoesPage.jsx";
import "./styles/central-integracoes.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ErrorBoundary>
      <CentralIntegracoesPage />
    </ErrorBoundary>
  </StrictMode>
);
