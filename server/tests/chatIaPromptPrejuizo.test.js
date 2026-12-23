// server/tests/chatIaPromptPrejuizo.test.js
//
// Regras do prompt para "saiu alguma venda com prejuízo?": usar vendas_prejuizo,
// dizer analisadas/válidas e nunca concluir ausência por total, ranking ou
// análise incompleta.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const { montarPromptSistema } = require("../services/chatIa/promptSistema");

const prompt = montarPromptSistema({ hoje: "2026-12-23" });
const linha = (trecho) => prompt.split("\n").find((l) => l.includes(trecho)) || "";

assert.match(linha("no vermelho"), /use vendas_prejuizo/);
assert.match(linha("Sempre diga quantas vendas"), /totais\.analisados.*totais\.pedidosValidos/);
assert.match(linha("Nunca conclua que não houve prejuízo"), /vendas_resumo.*vendas_top_produtos/);
assert.match(linha("cobertura.analiseCompleta"), /NUNCA diga que não houve prejuízo/);
assert.match(linha("não confunda com margem PROJETADA"), /margem_prejuizo/);
console.log("chatIaPromptPrejuizo: 5 checks ok");
