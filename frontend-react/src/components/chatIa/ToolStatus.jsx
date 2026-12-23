// frontend-react/src/components/chatIa/ToolStatus.jsx
//
// Indicador discreto das ferramentas que o assistente usou. O nome técnico
// (`carteira_resumo`) nunca aparece sozinho: vira um rótulo amigável. Erro
// fica visível na linha, sem competir com a resposta.

export const ROTULOS_TOOLS = {
  carteira_resumo: "carteira",
  vendas_resumo: "vendas",
  vendas_top_produtos: "ranking de produtos",
  vendas_prejuizo: "vendas com prejuízo",
  anuncios_situacao: "anúncios",
  margem_prejuizo: "margem",
  ads_resumo: "Ads",
  reputacao_conta: "reputação",
  comparar_meses: "comparativo de meses",
};

export function rotuloTool(nome) {
  if (!nome) return "ferramenta";
  return ROTULOS_TOOLS[nome] || String(nome);
}

function icone(estado) {
  if (estado === "ok") return "✓";
  if (estado === "erro") return "!";
  return "•";
}

/**
 * @param {{ ferramentas?: Array<{ id: string, nome: string, estado: "rodando"|"ok"|"erro", erro?: string|null }> }} props
 */
export function ToolStatus({ ferramentas }) {
  if (!Array.isArray(ferramentas) || ferramentas.length === 0) return null;

  return (
    <ul className="chat-ia__tools" aria-live="polite">
      {ferramentas.map((ferramenta) => {
        const rotulo = rotuloTool(ferramenta.nome);
        const texto =
          ferramenta.estado === "rodando"
            ? `Consultando ${rotulo}…`
            : ferramenta.estado === "erro"
              ? `Falha ao consultar ${rotulo}`
              : `Consultou ${rotulo}`;

        return (
          <li
            key={ferramenta.id}
            className={`chat-ia__tool is-${ferramenta.estado}`}
            title={ferramenta.estado === "erro" && ferramenta.erro ? ferramenta.erro : undefined}
          >
            <span className="chat-ia__tool-icone" aria-hidden="true">
              {icone(ferramenta.estado)}
            </span>
            <span>{texto}</span>
          </li>
        );
      })}
    </ul>
  );
}
