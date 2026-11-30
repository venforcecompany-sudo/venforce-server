// server/tests/centralVendasValidacaoComplementarSh.test.js
// O bloco do Shell (scripts/central-vendas-validacao-complementar.sh) com
// etapas FALSAS numa pasta temporária: nenhuma chamada real, nenhum banco.
//   · código ≠ 0 ⇒ para, mesmo com JSON escrito;
//   · parada limite/token ⇒ para; JSON inválido ⇒ para;
//   · arquivo antigo de outra execução nunca aparece no resultado.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SH = path.join(__dirname, "..", "scripts", "central-vendas-validacao-complementar.sh");

// stub: comportamento por etapa via env STUB_<conta>_<script>
const RAIZES = [];
test.after(() => { for (const r of RAIZES) fs.rmSync(r, { recursive: true, force: true }); });
function montar(comportamentos) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "cv-sh-"));
  RAIZES.push(raiz);
  fs.mkdirSync(path.join(raiz, "scripts"));
  fs.copyFileSync(SH, path.join(raiz, "scripts", "v.sh"));
  const stub = `
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, ...v] = a.slice(2).split("="); return [k, v.join("=")]; }));
const chave = process.env["STUB_" + args.conta + "_" + require("path").basename(process.argv[1], ".js").replace(/[^a-z]/gi, "")] || "ok";
const fs = require("fs");
const j = (o) => fs.writeFileSync(args.saida, JSON.stringify(o));
if (chave === "ok") { j({ chamadas: { total: 1 }, parada: null }); process.exit(0); }
if (chave === "erro_com_json") { j({ chamadas: { total: 1 }, parada: null }); console.error("falhou"); process.exit(1); }
if (chave === "limite") { j({ chamadas: { total: 1 }, parada: "limite" }); process.exit(0); }
if (chave === "json_ruim") { fs.writeFileSync(args.saida, "{\\"chamadas\\":"); process.exit(0); }
`;
  for (const n of ["central-vendas-rebate-validar.js", "central-vendas-reembolso-parcial-investigar.js"]) fs.writeFileSync(path.join(raiz, "scripts", n), stub);
  const env = { ...process.env, DATABASE_URL: "postgres://x@127.0.0.1:1/db", TMPDIR: raiz, ...comportamentos };
  return { raiz, rodar: () => spawnSync("bash", [path.join(raiz, "scripts", "v.sh")], { encoding: "utf8", env }) };
}
const R = (n) => `STUB_${n}`;

test("tudo ok ⇒ 3 etapas, status completo, exit 0", () => {
  const { rodar } = montar({});
  const r = rodar();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ok rebate_41[\s\S]*ok rebate_248[\s\S]*ok reembolso_248/);
  assert.match(r.stdout, /status=completo/);
});

test("código ≠ 0 com JSON escrito ⇒ PARA na etapa, nada segue, exit ≠ 0", () => {
  const { rodar } = montar({ [R("248_centralvendasrebatevalidar")]: "erro_com_json" });
  const r = rodar();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /PARE: etapa rebate_248 terminou com código 1/);
  assert.match(r.stdout, /saída da etapa que falhou \(rebate_248/);
  assert.doesNotMatch(r.stdout, /ok reembolso_248/);
  assert.match(r.stdout, /status=interrompido/);
});

test("parada por limite (rate limit) ⇒ PARA", () => {
  const { rodar } = montar({ [R("41_centralvendasrebatevalidar")]: "limite" });
  const r = rodar();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /PARE: parada por limite/);
  assert.doesNotMatch(r.stdout, /ok rebate_248/);
});

test("JSON incompleto ⇒ PARA", () => {
  const { rodar } = montar({ [R("248_centralvendasreembolsoparcialinvestigar")]: "json_ruim" });
  const r = rodar();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /saída incompleta/);
});

test("resultado antigo de outra execução nunca aparece", () => {
  const { raiz, rodar } = montar({ [R("41_centralvendasrebatevalidar")]: "limite" });
  const antiga = fs.mkdtempSync(path.join(raiz, "cv-validacao-ANTIGA-"));
  fs.writeFileSync(path.join(antiga, "reembolso_248.json"), JSON.stringify({ marcador: "RESULTADO_ANTIGO" }));
  fs.writeFileSync("/tmp/rr248.json", JSON.stringify({ marcador: "RESULTADO_ANTIGO" }));
  const r = rodar();
  assert.doesNotMatch(r.stdout, /RESULTADO_ANTIGO/);
  assert.doesNotMatch(r.stdout, /--- reembolso_248\.json ---/);
  fs.rmSync("/tmp/rr248.json", { force: true });
});
