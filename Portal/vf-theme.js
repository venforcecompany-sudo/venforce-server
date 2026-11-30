/*
 * VenForce — tema claro/escuro
 *
 * Carregar SÍNCRONO no <head>, antes de qualquer CSS:
 *   <script src="vf-theme.js"></script>
 * Aplica data-theme no <html> antes da primeira pintura (sem "flash" branco).
 *
 * Preferência em localStorage "vf-theme": "light" | "dark".
 * Sem preferência salva, o padrão é claro.
 *
 * Páginas que precisam ficar sempre claras (relatório público, impressão,
 * editores de arte) marcam <html data-vf-theme-lock="light"> e são ignoradas.
 *
 * API global: window.vfTheme.get() / .set("dark"|"light") / .toggle()
 * Dispara o evento "vf-theme-change" (detail: { theme }) no document.
 */
(function () {
  var KEY = "vf-theme";
  var root = document.documentElement;

  function lido() {
    try {
      var v = window.localStorage.getItem(KEY);
      return v === "dark" || v === "light" ? v : null;
    } catch (e) {
      return null;
    }
  }

  function travado() {
    return root.getAttribute("data-vf-theme-lock") === "light";
  }

  function aplicar(tema) {
    var efetivo = travado() ? "light" : tema;
    root.setAttribute("data-theme", efetivo);
    root.style.colorScheme = efetivo;
    return efetivo;
  }

  function get() {
    return lido() || "light";
  }

  function set(tema) {
    var t = tema === "dark" ? "dark" : "light";
    try {
      window.localStorage.setItem(KEY, t);
    } catch (e) {}
    var efetivo = aplicar(t);
    try {
      document.dispatchEvent(new CustomEvent("vf-theme-change", { detail: { theme: efetivo } }));
    } catch (e) {}
    return efetivo;
  }

  function toggle() {
    return set(get() === "dark" ? "light" : "dark");
  }

  aplicar(get());

  // Outra aba trocou o tema: acompanha.
  window.addEventListener("storage", function (ev) {
    if (ev.key === KEY) aplicar(get());
  });

  window.vfTheme = { get: get, set: set, toggle: toggle, locked: travado };
})();
