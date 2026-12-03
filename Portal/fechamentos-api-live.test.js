/* Portal/fechamentos-api-live.test.js
 *
 * Camada LIVE na tela da Central (sem redesign): só selos e um item de status.
 *   · sem `live` na resposta ⇒ nada muda (F.live null, nenhum selo);
 *   · pedido LIVE ⇒ "Hoje · provisório" / "Hoje · incompleto";
 *   · pedido oficial que mudou depois do noturno ⇒ "Mudou hoje: cancelado",
 *     valores do fechamento mantidos;
 *   · status do contexto mostra "Ao vivo · atualizado …" com consolidado até.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const src = fs.readFileSync(path.join(__dirname, "fechamentos-api.js"), "utf8");
const els = {};
const fakeEl = (id) => (els[id] = els[id] || { id, innerHTML: "", textContent: "", hidden: false, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {}, removeAttribute() {}, addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; }, closest() { return null; }, focus() {}, append() {} });
const sb = { window: { location: { replace() {}, hash: "" } }, document: { getElementById: fakeEl, querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {}, createElement() { return fakeEl("t"); }, body: { classList: { add() {}, remove() {} } } },
  localStorage: { getItem() { return "T"; }, setItem() {} }, fetch: async () => { throw new Error("fetch"); }, history: { replaceState() {} }, navigator: {}, CSS: { escape: (s) => s },
  AbortController: function () { this.signal = {}; this.abort = () => {}; }, requestAnimationFrame: (f) => f(), console, setTimeout, clearTimeout };
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(`${src}\n;globalThis.__T__ = { applyReadResponse, tagLive, liveStatusHtml, renderContextStatus, F };`, sb);
const { applyReadResponse, tagLive, liveStatusHtml, renderContextStatus, F } = sb.__T__;

let checks = 0;
const ok = (l, c) => { assert.ok(c, `FALHOU: ${l}`); checks += 1; console.log(`  ✓ ${l}`); };
const base = { ok: true, summary: {}, filteredSummary: {}, rows: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 0 }, motor: { status: "concluido" }, completude: null, snapshot: null, contexto: null, periodo: {} };

applyReadResponse(base);
ok("sem live na resposta: F.live nulo (tela como antes)", F.live === null);
ok("pedido oficial sem mudança: nenhum selo", tagLive({ camada: "oficial" }) === "" && tagLive({}) === "");

applyReadResponse({ ...base, live: { disponivel: true, pedidosLive: 3, alteracoesRecentes: 1, ultimaAtualizacao: "2026-12-03T18:20:00Z", oficialAte: "2026-12-02", coberturaIncompleta: false } });
ok("com live: F.live preenchido", F.live && F.live.pedidosLive === 3);
const st = liveStatusHtml(F.live);
ok("status: 'Ao vivo · atualizado …' com consolidado até", st.includes("Ao vivo") && st.includes("atualizado") && st.includes("Consolidado até 02/12/2026"));
applyReadResponse({ ...base, live: { disponivel: false, motivo: "tabelas_ausentes" } });
ok("live indisponível: nada aparece", F.live === null);

ok("pedido LIVE provisório", tagLive({ camada: "live", resultadoStatusLive: "provisorio" }).includes("Hoje · provisório"));
ok("pedido LIVE incompleto", tagLive({ camada: "live", resultadoStatusLive: "incompleto" }).includes("Hoje · incompleto"));
const mud = tagLive({ camada: "oficial", alteracaoRecente: { status: "cancelled", mlAtualizadoEm: "2026-12-03T17:40:00Z" } });
ok("oficial alterado depois do noturno: 'Mudou hoje: cancelado'", mud.includes("Mudou hoje: cancelado") && mud.includes("valores mostrados são os do fechamento"));

console.log(`fechamentos-api-live.test.js: ${checks} verificacoes OK`);
