import { useState } from "react";
import { VFBanner, VFButton } from "../ui/index.js";
import { Modal } from "./Modal.jsx";

export function Confirmacao({ titulo, children, rotulo, onConfirmar, onFechar, extra }) {
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState(null);
  async function confirmar() {
    setOcupado(true); setErro(null);
    try { await onConfirmar(); onFechar(); } catch (e) { setErro(e.message); setOcupado(false); }
  }
  return (
    <Modal titulo={titulo} onFechar={onFechar} rodape={<>{extra}<VFButton variant="ghost" onClick={onFechar} disabled={ocupado}>{rotulo ? "Voltar" : "Fechar"}</VFButton>{rotulo && <VFButton variant="primary" onClick={confirmar} loading={ocupado}>{rotulo}</VFButton>}</>}>
      <div className="ci-passo">{erro && <VFBanner tone="danger" title={erro} />}{children}</div>
    </Modal>
  );
}
