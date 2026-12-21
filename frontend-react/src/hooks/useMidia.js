import { useEffect, useState } from "react";

// Acompanha uma media query. Sem matchMedia (testes), sempre false.
export function useMidia(consulta) {
  const [casa, setCasa] = useState(() => window.matchMedia?.(consulta)?.matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(consulta);
    if (!m) return undefined;
    const ouvir = () => setCasa(m.matches);
    ouvir();
    m.addEventListener("change", ouvir);
    return () => m.removeEventListener("change", ouvir);
  }, [consulta]);
  return casa;
}
