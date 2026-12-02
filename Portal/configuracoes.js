import { vfApi } from "./vf-api.js";

const perfilForm = document.getElementById("perfil-form");
const nomeInput = document.getElementById("perfil-nome");
const emailInput = document.getElementById("perfil-email");
const perfilStatus = document.getElementById("perfil-status");
const perfilSubmit = perfilForm.querySelector('[type="submit"]');
const perfilFieldset = perfilForm.querySelector("fieldset");
const senhaForm = document.getElementById("senha-form");
const senhaStatus = document.getElementById("senha-status");
const senhaSubmit = senhaForm.querySelector('[type="submit"]');
const senhaFieldset = senhaForm.querySelector("fieldset");

function status(element, message, kind = "info") {
  element.textContent = message;
  element.dataset.kind = message ? kind : "";
}

function errorMessage(error, fallback) {
  if (error && typeof error.message === "string" && error.message.trim()) return error.message;
  return fallback;
}

async function carregarPerfil() {
  status(perfilStatus, "Carregando seus dados…", "info");
  try {
    const data = await vfApi.get("/me/perfil");
    if (!data || data.ok !== true || !data.perfil) throw new Error("Não foi possível carregar seus dados.");
    nomeInput.value = typeof data.perfil.nome === "string" ? data.perfil.nome : "";
    emailInput.value = typeof data.perfil.email === "string" ? data.perfil.email : "";
    nomeInput.disabled = false;
    perfilSubmit.disabled = false;
    perfilFieldset.disabled = false;
    status(perfilStatus, "", "info");
  } catch (error) {
    status(perfilStatus, errorMessage(error, "Não foi possível carregar seus dados. Tente novamente."), "error");
  }
}

perfilForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (perfilSubmit.disabled) return;
  const nome = nomeInput.value.trim();
  if (!nome) {
    status(perfilStatus, "Informe seu nome.", "error");
    nomeInput.focus();
    return;
  }
  if (Array.from(nome).length > 120) {
    status(perfilStatus, "O nome deve ter no máximo 120 caracteres.", "error");
    nomeInput.focus();
    return;
  }
  perfilSubmit.disabled = true;
  perfilFieldset.disabled = true;
  status(perfilStatus, "Salvando alterações…", "info");
  try {
    const data = await vfApi.patch("/me/perfil", { body: { nome } });
    if (!data || data.ok !== true || !data.perfil) throw new Error("Não foi possível atualizar seu perfil.");
    nomeInput.value = typeof data.perfil.nome === "string" ? data.perfil.nome : nome;
    if (typeof data.perfil.email === "string") emailInput.value = data.perfil.email;
    try {
      const raw = localStorage.getItem("vf-user");
      const user = raw ? JSON.parse(raw) : {};
      localStorage.setItem("vf-user", JSON.stringify({ ...user, nome: nomeInput.value }));
    } catch { /* cache local indisponível: o perfil salvo continua válido no servidor */ }
    status(perfilStatus, "Nome atualizado com sucesso.", "success");
  } catch (error) {
    status(perfilStatus, errorMessage(error, "Não foi possível atualizar seu nome. Tente novamente."), "error");
  } finally {
    perfilSubmit.disabled = false;
    perfilFieldset.disabled = false;
  }
});

senhaForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (senhaSubmit.disabled) return;

  const atualInput = document.getElementById("senha-atual");
  const novaInput = document.getElementById("senha-nova");
  const confirmacaoInput = document.getElementById("senha-confirmacao");
  const senhaAtual = atualInput.value;
  const novaSenha = novaInput.value;
  const confirmacao = confirmacaoInput.value;
  const comprimento = Array.from(novaSenha).length;
  const bytes = new TextEncoder().encode(novaSenha).length;

  if (!senhaAtual) {
    status(senhaStatus, "Informe sua senha atual.", "error"); atualInput.focus(); return;
  }
  if (comprimento < 12) {
    status(senhaStatus, "A nova senha precisa ter pelo menos 12 caracteres.", "error"); novaInput.focus(); return;
  }
  if (bytes > 72) {
    status(senhaStatus, "A nova senha excede o limite de 72 bytes em UTF-8.", "error"); novaInput.focus(); return;
  }
  if (novaSenha !== confirmacao) {
    status(senhaStatus, "A confirmação não corresponde à nova senha.", "error"); confirmacaoInput.focus(); return;
  }

  senhaSubmit.disabled = true;
  senhaFieldset.disabled = true;
  status(senhaStatus, "Atualizando senha…", "info");
  try {
    const data = await vfApi.put("/me/senha", { body: { senhaAtual, novaSenha } });
    if (!data || data.ok !== true) throw new Error("Não foi possível atualizar sua senha.");
    senhaForm.reset();
    status(senhaStatus, "Senha atualizada com sucesso.", "success");
  } catch (error) {
    status(senhaStatus, errorMessage(error, "Não foi possível atualizar sua senha. Tente novamente."), "error");
  } finally {
    senhaSubmit.disabled = false;
    senhaFieldset.disabled = false;
  }
});

// Mantém os formulários inacessíveis até que seus handlers estejam registrados.
senhaSubmit.disabled = false;
senhaFieldset.disabled = false;
carregarPerfil();
