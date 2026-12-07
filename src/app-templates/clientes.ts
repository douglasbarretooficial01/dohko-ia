import { page } from "./base.js";

/**
 * Cadastro de clientes: ficha para o cliente preencher (pelo link ou no balcão, no tablet).
 * Dados pessoais vão para uma coleção privada: só o dono vê, no painel Dados, e exporta para o Excel.
 */
export const clientes = page({
  title: "Cadastro de clientes",
  config: String.raw`
  negocio: "Ótica Visão Clara",
  descricao: "Faça seu cadastro e receba ofertas e lembretes exclusivos",
  cor: "#00796B",
  whatsapp: "11999990000",          // WhatsApp do negócio, com DDD
  pedirCpf: true,                   // false = não pede CPF
  pedirEndereco: true,              // busca o endereço pelo CEP automaticamente
  comoConheceu: ["Instagram", "Google", "Indicação de amigo", "Passei na frente", "Outro"],
  privacidade: "Usamos seus dados só para atendimento, lembretes e ofertas da loja. Você pode pedir a exclusão a qualquer momento.",`,
  body: String.raw`
<header class="topo"><div class="wrap">
  <h1 data-negocio></h1>
  <p id="descricao"></p>
</div></header>
<main class="wrap">
  <form class="card" id="form" novalidate>
    <h2>Seus dados</h2>
    <label for="nome">Nome completo</label>
    <input id="nome" required maxlength="100" autocomplete="name">
    <div class="grid">
      <div><label for="telefone">WhatsApp</label><input id="telefone" required inputmode="tel" placeholder="(11) 99999-0000" autocomplete="tel"></div>
      <div><label for="email">E-mail (opcional)</label><input id="email" type="email" maxlength="120" autocomplete="email"></div>
      <div><label for="nascimento">Data de nascimento</label><input id="nascimento" type="date"></div>
      <div id="blocoCpf"><label for="cpf">CPF</label><input id="cpf" inputmode="numeric" maxlength="14" placeholder="000.000.000-00"></div>
    </div>
    <div id="blocoEndereco">
      <h3 style="margin-top:18px">Endereço</h3>
      <div class="grid">
        <div><label for="cep">CEP</label><input id="cep" inputmode="numeric" maxlength="9" placeholder="00000-000" autocomplete="postal-code"></div>
        <div><label for="rua">Rua</label><input id="rua" maxlength="120"></div>
        <div><label for="numero">Número</label><input id="numero" maxlength="20"></div>
        <div><label for="bairro">Bairro</label><input id="bairro" maxlength="80"></div>
        <div><label for="cidade">Cidade / UF</label><input id="cidade" maxlength="80"></div>
      </div>
    </div>
    <label for="origem">Como conheceu a gente?</label>
    <select id="origem"><option value="">Escolha…</option></select>
    <label class="check" style="margin-top:14px"><input type="checkbox" id="ofertas" checked> Quero receber ofertas e lembretes pelo WhatsApp</label>
    <label class="check"><input type="checkbox" id="aceite"> <span>Li e concordo: <span id="privacidade" class="muted"></span></span></label>
    <button class="btn block" id="enviar" type="submit" style="margin-top:14px">Concluir cadastro</button>
    <div id="msg" class="msg" hidden></div>
  </form>
  <section class="card" id="sucesso" hidden>
    <h2>Cadastro feito ✓</h2>
    <p id="sucessoTexto"></p>
    <a class="btn zap" id="zap" target="_blank" rel="noopener">Falar com a loja no WhatsApp</a>
    <button class="btn sec" id="outro" type="button">Cadastrar outra pessoa</button>
  </section>
</main>`,
  script: String.raw`
$("#descricao").textContent = CONFIG.descricao;
$("#privacidade").textContent = CONFIG.privacidade;
$("#blocoCpf").hidden = !CONFIG.pedirCpf;
$("#blocoEndereco").hidden = !CONFIG.pedirEndereco;
CONFIG.comoConheceu.forEach(function (o) { var e = document.createElement("option"); e.textContent = o; $("#origem").appendChild(e); });

/** Confere os dígitos verificadores do CPF. */
function cpfValido(v) {
  var c = soDigitos(v);
  if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  for (var t = 9; t < 11; t++) {
    var s = 0;
    for (var i = 0; i < t; i++) s += Number(c[i]) * (t + 1 - i);
    if (((10 * s) % 11) % 10 !== Number(c[t])) return false;
  }
  return true;
}
$("#cpf").addEventListener("input", function (e) {
  var d = soDigitos(e.target.value).slice(0, 11);
  e.target.value = d.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2");
});
$("#cep").addEventListener("input", async function (e) {
  var d = soDigitos(e.target.value).slice(0, 8);
  e.target.value = d.length > 5 ? d.slice(0, 5) + "-" + d.slice(5) : d;
  if (d.length !== 8) return;
  try {
    var r = await fetch("https://viacep.com.br/ws/" + d + "/json/");
    var j = await r.json();
    if (j.erro) return aviso("#msg", "CEP não encontrado. Preencha o endereço à mão.", "info");
    $("#rua").value = j.logradouro || ""; $("#bairro").value = j.bairro || "";
    $("#cidade").value = (j.localidade || "") + (j.uf ? " / " + j.uf : "");
    aviso("#msg", ""); $("#numero").focus();
  } catch (err) { /* sem internet ou CEP fora do ar: a pessoa preenche à mão */ }
});

$("#form").addEventListener("submit", async function (e) {
  e.preventDefault();
  var nome = $("#nome").value.trim(), tel = $("#telefone").value.trim(), email = $("#email").value.trim();
  if (nome.length < 3) return aviso("#msg", "Informe o nome completo.", "erro");
  if (!telefoneValido(tel)) return aviso("#msg", "Informe um WhatsApp com DDD.", "erro");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return aviso("#msg", "Confira o e-mail.", "erro");
  if (CONFIG.pedirCpf && $("#cpf").value && !cpfValido($("#cpf").value)) return aviso("#msg", "CPF inválido. Confira os números.", "erro");
  if (!$("#aceite").checked) return aviso("#msg", "Para concluir, marque que concorda com o uso dos dados.", "erro");
  var b = $("#enviar"); b.disabled = true; b.textContent = "Enviando…"; aviso("#msg", "");
  try {
    await dohko.enviar("clientes", {
      nome: nome, telefone: tel, email: email, nascimento: $("#nascimento").value,
      cpf: CONFIG.pedirCpf ? $("#cpf").value : "",
      cep: $("#cep").value, rua: $("#rua").value.trim(), numero: $("#numero").value.trim(), bairro: $("#bairro").value.trim(), cidade: $("#cidade").value.trim(),
      como_conheceu: $("#origem").value, aceita_ofertas: $("#ofertas").checked ? "sim" : "não", consentimento_lgpd: new Date().toISOString(),
    });
    $("#sucessoTexto").textContent = "Obrigado, " + nome.split(" ")[0] + "! Seus dados foram recebidos pela " + CONFIG.negocio + ".";
    $("#zap").href = dohko.whatsapp(CONFIG.whatsapp, "Olá! Acabei de fazer meu cadastro. Meu nome é " + nome + ".");
    $("#form").hidden = true; $("#sucesso").hidden = false;
  } catch (err) {
    aviso("#msg", err.message, "erro");
  } finally {
    b.disabled = false; b.textContent = "Concluir cadastro";
  }
});
$("#outro").addEventListener("click", function () {
  $("#form").reset(); aviso("#msg", ""); $("#form").hidden = false; $("#sucesso").hidden = true; $("#nome").focus();
});
`,
});
