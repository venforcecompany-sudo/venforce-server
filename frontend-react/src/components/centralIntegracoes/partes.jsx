// Peças pequenas compartilhadas pelas áreas da Central.
import { useState } from "react";
import { VFButton, VFStatus, VFTooltip } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import { descreverApp, tomDoApp } from "../../utils/integracoes/aplicativo.js";
import { APPS, ESTADO_APP, MARKETPLACES, SITUACOES } from "../../utils/integracoes/modelo.js";
import { Icone } from "./icones.jsx";

export function LogoMarketplace({ marketplace, tam = 20 }) {
  const m = MARKETPLACES[marketplace];
  return <img className="ci-logo" src={m.icone} alt={m.rotulo} title={m.rotulo} width={tam} height={tam} />;
}

export const rotuloApp = (app) => APPS[app].curto || APPS[app].rotulo;

export function EstadoApp({ analise, curto = false }) {
  const e = analise.lojaDivergente ? { rotulo: "Loja divergente" } : ESTADO_APP[analise.estado];
  return <VFStatus tone={tomDoApp(analise)} className={analise.estado === "aguardando_refresh" ? "ci-anel" : undefined}>{(curto && e.curto) || e.rotulo}</VFStatus>;
}

// ● ERP  ● Marketing  ○ Product — forma e cor do estado, nome por extenso. O
// tooltip traz conexão, renovação e motivo da falha como o servidor informou.
export function AppsResumo({ analise, agora }) {
  const lista = analise.apps.map((a) => ({ a, d: descreverApp(a, agora) }));
  return (
    <VFTooltip content={<span className="ci-dica">{lista.map(({ a, d }) => <span key={a.app}><strong>{d.nome}: {d.estado.toLowerCase()}</strong>{d.detalhes.map((t) => <span key={t}>{t}</span>)}</span>)}</span>}>
      <span className="ci-apps" role="img" aria-label={lista.map(({ d }) => `${d.nome}: ${[d.estado.toLowerCase(), ...d.detalhes].join(", ")}`).join("; ")}>
        {analise.apps.map((a) => (
          <VFStatus key={a.app} tone={tomDoApp(a)} className={cx("ci-app", a.estado === "aguardando_refresh" && "ci-anel", !a.conectado && "is-fora")}>
            {rotuloApp(a.app)}
          </VFStatus>
        ))}
      </span>
    </VFTooltip>
  );
}

export function Situacao({ situacao }) {
  const s = SITUACOES[situacao];
  return <VFStatus tone={s.tom}>{s.rotulo}</VFStatus>;
}

export async function copiarTexto(texto) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(texto);
      return true;
    }
  } catch { /* tenta o caminho antigo */ }
  const ta = document.createElement("textarea");
  ta.value = texto;
  ta.style.cssText = "position:fixed;opacity:0";
  // Dentro do diálogo aberto: fora dele o foco preso do Radix impede a seleção.
  (document.querySelector('[role="dialog"][data-state="open"]') || document.body).appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}

export function BotaoCopiar({ texto, children, ...props }) {
  const [estado, setEstado] = useState(null);
  async function copiar() {
    setEstado((await copiarTexto(texto)) ? "ok" : "falhou");
    setTimeout(() => setEstado(null), 1800);
  }
  return (
    <VFButton size="sm" onClick={copiar} {...props}>
      <Icone nome={estado === "ok" ? "ok" : "copiar"} tam={14} />
      <span aria-live="polite">{estado === "ok" ? "Copiado" : estado === "falhou" ? "Não foi possível copiar" : children}</span>
    </VFButton>
  );
}
