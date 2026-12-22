// Menu contextual (visual .vf-menu da Fundação V2). Renderizado em <body> para
// não ser cortado pela tabela; setas, Home/End, Esc e Tab como menu nativo.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../utils/cx.js";
import { Icone } from "./icones.jsx";

export function MenuAcoes({ rotulo, itens }) {
  const [aberto, setAberto] = useState(false);
  const [pos, setPos] = useState(null);
  const gatilho = useRef(null);
  const menu = useRef(null);

  function fechar(devolverFoco = true) {
    setAberto(false);
    setPos(null);
    if (devolverFoco) gatilho.current?.focus();
  }

  useLayoutEffect(() => {
    if (!aberto || !menu.current) return;
    const g = gatilho.current.getBoundingClientRect();
    const m = menu.current.getBoundingClientRect();
    const abaixo = g.bottom + 4 + m.height <= window.innerHeight - 8;
    // Invisível por opacidade, não por visibility: elemento oculto não recebe foco.
    setPos({ top: abaixo ? g.bottom + 4 : Math.max(8, g.top - 4 - m.height), left: Math.max(8, g.right - m.width) });
    menu.current.querySelector('[role="menuitem"]:not(:disabled)')?.focus();
  }, [aberto]);

  useEffect(() => {
    if (!aberto) return undefined;
    const fora = (e) => { if (!menu.current?.contains(e.target) && !gatilho.current?.contains(e.target)) fechar(false); };
    const rolar = () => fechar(false);
    document.addEventListener("pointerdown", fora);
    window.addEventListener("scroll", rolar, true);
    window.addEventListener("resize", rolar);
    return () => {
      document.removeEventListener("pointerdown", fora);
      window.removeEventListener("scroll", rolar, true);
      window.removeEventListener("resize", rolar);
    };
  }, [aberto]);

  function teclas(e) {
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); }
      fechar();
      return;
    }
    const lista = [...menu.current.querySelectorAll('[role="menuitem"]:not(:disabled)')];
    const i = lista.indexOf(document.activeElement);
    const alvo = { ArrowDown: (i + 1) % lista.length, ArrowUp: (i - 1 + lista.length) % lista.length, Home: 0, End: lista.length - 1 }[e.key];
    if (alvo !== undefined) { e.preventDefault(); lista[alvo].focus(); }
  }

  return (
    <>
      <button
        ref={gatilho} type="button" className="vf-btn vf-btn--ghost vf-btn--icon vf-btn--sm ci-menu-gatilho"
        aria-haspopup="menu" aria-expanded={aberto} aria-label={rotulo}
        onClick={(e) => { e.stopPropagation(); if (aberto) fechar(); else setAberto(true); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !aberto) { e.preventDefault(); setAberto(true); } }}
      >
        <Icone nome="menu" />
      </button>
      {aberto && createPortal(
        <div ref={menu} className="vf-menu ci-menu" role="menu" aria-label={rotulo} style={pos || { opacity: 0, top: 0, left: 0 }} onKeyDown={teclas} onClick={(e) => e.stopPropagation()}>
          {itens.filter(Boolean).map((it, i) => it.separador
            ? (it.titulo ? <div key={i} className="vf-menu__label ci-menu__grupo">{it.titulo}</div> : <div key={i} className="vf-menu__separator" role="separator" />)
            : (
              <button key={i} type="button" role="menuitem" tabIndex={-1} disabled={it.desabilitado} title={it.motivo}
                className={cx("vf-menu__item", it.perigo && "is-danger")} onClick={() => { fechar(); it.acao(); }}>
                {it.rotulo}
              </button>
            ))}
        </div>, document.body)}
    </>
  );
}
