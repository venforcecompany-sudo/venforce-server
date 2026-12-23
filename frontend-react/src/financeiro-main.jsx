// frontend-react/src/financeiro-main.jsx
// Ponto de entrada do Financeiro V3 (F4.1) — mesmo padrão de visao-main.jsx:
// ilha React sobre o Shell V3 (vf-shell.js/vf-context.js), sem layout.js.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import FinanceiroPage from "./pages/FinanceiroPage.jsx";
import "./styles/financeiro.css";
import "./styles/financeiro-mesa.css";
import "./styles/financeiro-shopee-v3.css";
import "./styles/financeiro-composicao.css";
import "./styles/financeiro-biblioteca.css";
import "./styles/financeiro-refino.css";
import "./styles/financeiro-comparativo.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ErrorBoundary>
      <FinanceiroPage />
    </ErrorBoundary>
  </StrictMode>
);
