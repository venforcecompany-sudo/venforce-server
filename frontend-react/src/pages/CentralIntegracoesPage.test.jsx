import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErroIntegracao, integracoesApi } from "../services/integracoes/index.js";
import CentralIntegracoesPage from "./CentralIntegracoesPage.jsx";

const app = (id, x = {}) => ({ app: id, grant: null, estado: "sem_autorizacao", motivo: "SEM_GRANT", conectado: false, utilizavel: false, exigeSeller: true, linkUnificado: true, lojaDivergente: false, proxima: null, ...x });
const vivo = (id) => app(id, { estado: "conectado", motivo: null, conectado: true, utilizavel: true, exigeSeller: false, grant: { status: "active", autorizadoEm: "2026-12-01T10:00:00Z", ultimoRefreshEm: "2026-12-21T10:00:00Z", expiraEm: "2099-01-01T00:00:00Z" } });
const conta = (id, cliente, { apps, situacao, ...x }) => {
  const n = apps.filter((a) => a.conectado).length;
  return {
    conta: { id, nome: "Loja principal", marketplace: "shopee", cliente: { id: 100 + id, nome: cliente }, squad: { id: 1, nome: "Litoral" }, gestor: null, lojaVinculada: "900100001", lojaNome: null, verificacao: null, jornada: null, solicitacao: null, ...x.conta },
    analise: { situacao, apps, capacidades: [], conflito: null, jornadaSituacao: null, eixos: { tecnica: { estado: "ok" }, identidade: { estado: x.identidade || "nao_verificada" }, cobertura: { estado: n === 3 ? "completa" : n ? "parcial" : "nenhuma", conectados: n, total: 3 }, operacao: { estado: "disponivel" } } },
    pendencias: x.pendencias || [], renovadaEm: null,
  };
};
const boa = conta(1, "Ateliê Um", { apps: ["erp", "marketing", "produto"].map(vivo), situacao: "operacional" });
const falta = conta(2, "Bazar Dois", { apps: ["erp", "marketing", "produto"].map((a) => app(a)), situacao: "desconectada", conta: { lojaVinculada: null }, identidade: "sem_vinculo",
  pendencias: [{ id: "2:X", codigo: "CONTA_SEM_AUTORIZACAO", contaId: 2, tipo: "sem_conexao", severidade: "cobertura", titulo: "Conta nunca conectada", evidencia: "Nenhuma autorização registrada.", impacto: "Nada parou.", responsavel: "administracao", acao: "gerar_link", funcoes: 1, desde: null }] });
const dados = (x = {}) => ({ perfil: "admin", vinculo: "admin", atualizadoEm: "2026-12-21T12:00:00Z", itens: [boa, falta], opcoes: { squads: [], gestores: [] }, clientes: [{ id: 101, nome: "Ateliê Um", slug: "atelie" }, { id: 102, nome: "Bazar Dois", slug: "bazar" }], jornadaHabilitada: true, ...x });
const erro = (status, code = "X", texto = "Falhou.") => new ErroIntegracao(code, texto, status);

beforeEach(() => {
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  window.history.replaceState(null, "", "/central-integracoes.html");
  vi.spyOn(integracoesApi, "carregar").mockResolvedValue(dados());
});
afterEach(() => vi.restoreAllMocks());
const abrir = async () => { render(<CentralIntegracoesPage />); await screen.findByText("Ateliê Um"); };

describe("Central de Integrações", () => {
  it("sem permissão, desligada, erro e sem carteira têm mensagens próprias e nenhuma conta", async () => {
    for (const [resposta, texto] of [[erro(403), "Você não tem acesso a esta tela"], [erro(404, "INTEGRACOES_DESABILITADA"), "Central de Integrações indisponível"], [erro(500), "Não foi possível carregar as integrações"]]) {
      integracoesApi.carregar.mockRejectedValueOnce(resposta);
      const { unmount } = render(<CentralIntegracoesPage />);
      expect(await screen.findByText(texto)).toBeInTheDocument();
      expect(document.querySelectorAll(".ci-linha").length).toBe(0);
      unmount();
    }
    integracoesApi.carregar.mockResolvedValueOnce(dados({ perfil: "gestor", vinculo: "nenhum", itens: [] }));
    render(<CentralIntegracoesPage />);
    expect(await screen.findByText("Nenhuma carteira atribuída a você")).toBeInTheDocument();
  });

  it("falha ao atualizar mantém os dados e avisa de quando são", async () => {
    await abrir();
    integracoesApi.carregar.mockRejectedValueOnce(erro(0, "REDE", "Sem resposta."));
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    expect(await screen.findByText(/Não foi possível atualizar\. Os dados abaixo são das 09:00/)).toBeInTheDocument();
    expect(screen.getByText("Ateliê Um")).toBeInTheDocument();
  });

  it("perder o acesso no meio do uso tira as contas da tela", async () => {
    await abrir();
    integracoesApi.carregar.mockRejectedValueOnce(erro(403));
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    await screen.findByText("Você não tem acesso a esta tela");
    expect(screen.queryByText("Ateliê Um")).toBeNull();
  });

  it("o perfil vem do servidor: gestor pede, não gera, mesmo com outro papel no navegador", async () => {
    localStorage.setItem("vf-user", JSON.stringify({ role: "admin" }));
    integracoesApi.carregar.mockResolvedValue(dados({ perfil: "gestor", vinculo: "carteira" }));
    await abrir();
    expect(screen.getByRole("button", { name: "Solicitar integração" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Solicitar autorização" })).toBeInTheDocument();
    expect(screen.queryByText("Gerar link")).toBeNull();
    localStorage.clear();
  });

  it("gestor da carteira gera o link: mensagem com cliente, conta e loja; sem cancelar nem validade", async () => {
    const pode = { permissoes: { gerarLink: true, suporte: false } };
    const minha = { ...falta, conta: { ...falta.conta, ...pode } };
    const ativa = { ...minha, conta: { ...minha.conta, jornada: { shopIdEsperado: "900200002", criadoEm: "2026-12-21T12:00:00Z", expiraEm: "2026-12-24T12:00:00Z" } }, analise: { ...minha.analise, jornadaSituacao: "ativa" } };
    integracoesApi.carregar.mockResolvedValueOnce(dados({ perfil: "gestor", vinculo: "carteira", itens: [boa, minha] }));
    vi.spyOn(integracoesApi, "validarLoja").mockResolvedValue({ shopId: "900200002" });
    const gerar = vi.spyOn(integracoesApi, "gerarAutorizacao").mockResolvedValue({ link: "https://exemplo.invalid/c#t=abc", jornada: { shopIdEsperado: "900200002", apps: ["erp", "marketing", "produto"], expiraEm: "2026-12-24T12:00:00Z" }, substituiu: false });
    await abrir();
    expect(screen.getByRole("button", { name: "Nova integração" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gerar link" }));
    const d = await screen.findByRole("dialog", { name: /Nova autorização/ });
    fireEvent.change(within(d).getByPlaceholderText("Só números"), { target: { value: "900200002" } });
    fireEvent.click(within(d).getByRole("button", { name: "Continuar" }));
    fireEvent.click(await within(d).findByRole("button", { name: "Revisar" }));
    expect(within(d).queryByText("Validade do link")).toBeNull();
    integracoesApi.carregar.mockResolvedValue(dados({ perfil: "gestor", vinculo: "carteira", itens: [boa, ativa] }));
    fireEvent.click(within(d).getByRole("button", { name: "Gerar link" }));
    await within(d).findByText("Mensagem para o seller");
    const msg = d.querySelector("textarea.ci-mensagem");
    expect(gerar).toHaveBeenCalledWith(2, expect.objectContaining({ shopIdEsperado: "900200002", validadeHoras: undefined }));
    expect(msg.value).toMatch(/Loja principal, de Bazar Dois/);
    expect(msg.value).toMatch(/Shop ID 900200002/);
    expect(within(d).getByRole("button", { name: "Copiar mensagem" })).toBeInTheDocument();
    expect(within(d).queryByRole("button", { name: "Cancelar link" })).toBeNull();
  });

  it("gestor diante de conflito pede suporte; membro sem permissão continua solicitando", async () => {
    const conflito = { ...falta, conta: { ...falta.conta, permissoes: { gerarLink: false, suporte: true } }, analise: { ...falta.analise, situacao: "conflito" } };
    integracoesApi.carregar.mockResolvedValueOnce(dados({ perfil: "gestor", vinculo: "carteira", itens: [boa, conflito] }));
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: /Ações de Bazar Dois/ }));
    expect(await screen.findByRole("menuitem", { name: "Solicitar suporte" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Solicitar integração" })).toBeInTheDocument();
  });

  it("não lê nem apaga o cliente e a conta que o Shell guarda na URL", async () => {
    window.history.replaceState(null, "", "/central-integracoes.html?cliente=bazar&conta=2&marketplace=shopee");
    await abrir();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await waitFor(() => expect(window.location.search).toBe("?cliente=bazar&conta=2"));
  });

  it("filtra pelo cliente ativo do Portal e volta à carteira inteira", async () => {
    await abrir();
    act(() => { document.dispatchEvent(new CustomEvent("vf:context", { detail: { state: "READY", context: { clienteId: 102, clienteSlug: "bazar" }, cliente: { id: 102, nome: "Bazar Dois" } } })); });
    fireEvent.click(screen.getByLabelText("Só Bazar Dois"));
    expect(screen.queryByText("Ateliê Um")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(screen.getByText("Ateliê Um")).toBeInTheDocument();
  });

  it("vindo de Clientes e Contas: abre o assistente da conta pedida uma vez e mostra a volta", async () => {
    window.history.replaceState(null, "", "/central-integracoes.html?integracao=2&autorizar=1&origem=clientes&cliente=bazar");
    await abrir();
    const d = await screen.findByRole("dialog", { name: /Nova autorização/ });
    expect(within(d).getAllByText(/Bazar Dois/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Voltar para Clientes e Contas", hidden: true }).getAttribute("href")).toBe("clientes.html?cliente=bazar");
    await waitFor(() => expect(window.location.search).not.toMatch(/autorizar/));
    expect(window.location.search).toMatch(/origem=clientes/);
  });

  it("conta fora do que o servidor entregou não abre nada pela URL", async () => {
    window.history.replaceState(null, "", "/central-integracoes.html?integracao=999&autorizar=1");
    await abrir();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("nova integração (admin) leva ao cadastro existente, com volta marcada", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Nova integração" }));
    const d = await screen.findByRole("dialog");
    expect(within(d).getByRole("link", { name: "Cadastrar novo cliente" }).getAttribute("href")).toBe("clientes.html?acao=novo-cliente&retorno=central");
    fireEvent.change(within(d).getByRole("combobox"), { target: { value: "101" } });
    fireEvent.click(within(d).getByRole("button", { name: /Shopee/ }));
    expect(within(d).getByRole("link", { name: "Adicionar conta Shopee a Ateliê Um" }).getAttribute("href")).toBe("clientes.html?cliente=atelie&acao=nova-conta&mp=shopee&retorno=central");
  });

  it("conta sem vínculo exige Shop ID antes de seguir, e a recusa do servidor aparece no campo", async () => {
    vi.spyOn(integracoesApi, "validarLoja").mockRejectedValueOnce(erro(409, "SHOP_EM_OUTRA_CONTA", "Esta loja Shopee já está vinculada a outra conta."));
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Gerar link" }));
    const d = await screen.findByRole("dialog");
    fireEvent.click(within(d).getByRole("button", { name: "Continuar" }));
    expect(await within(d).findByText("Informe o Shop ID da loja desta conta.")).toBeInTheDocument();
    expect(integracoesApi.validarLoja).not.toHaveBeenCalled();
    fireEvent.change(within(d).getByPlaceholderText("Só números"), { target: { value: "900107733" } });
    fireEvent.click(within(d).getByRole("button", { name: "Continuar" }));
    expect(await within(d).findByText("Esta loja Shopee já está vinculada a outra conta.")).toBeInTheDocument();
  });
});
