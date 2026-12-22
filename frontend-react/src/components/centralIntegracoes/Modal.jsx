// Modal da Central sobre Radix Dialog, com o visual .vf-overlay/.vf-modal da
// Fundação V2. Montar = abrir, como VFDrawer.
import * as Dialog from "@radix-ui/react-dialog";
import { cx } from "../../utils/cx.js";

export function Modal({ titulo, descricao, onFechar, largo = false, topo, rodape, children, className }) {
  return (
    <Dialog.Root open onOpenChange={(aberto) => { if (!aberto) onFechar(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="vf-overlay is-open ci-overlay">
          <Dialog.Content className={cx("vf-modal", largo && "vf-modal--lg", "ci-modal", className)} {...(descricao ? {} : { "aria-describedby": undefined })}>
            <header className="vf-modal__header">
              <div className="vf-drawer__heading">
                <Dialog.Title className="vf-modal__title">{titulo}</Dialog.Title>
                {descricao && <Dialog.Description className="vf-drawer__subtitle">{descricao}</Dialog.Description>}
              </div>
              <Dialog.Close asChild>
                <button type="button" className="vf-btn vf-btn--ghost vf-btn--icon vf-btn--sm" aria-label="Fechar">✕</button>
              </Dialog.Close>
            </header>
            {topo}
            <div className="vf-modal__body">{children}</div>
            {rodape && <footer className="vf-modal__footer">{rodape}</footer>}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
