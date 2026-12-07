import { page } from "./base.js";

/** Salão / barbearia / clínica: o cliente escolhe serviço, dia e horário livre; o dono recebe o agendamento. */
export const salao = page({
  title: "Agendamento online",
  config: String.raw`
  negocio: "Studio Bela Vista",
  descricao: "Agende seu horário em menos de 1 minuto",
  cor: "#c2185b",
  whatsapp: "11999990000",          // WhatsApp do salão, com DDD
  endereco: "Rua das Flores, 123 - Centro",
  diasAbertos: [2, 3, 4, 5, 6],      // 0 = domingo, 1 = segunda ... 6 = sábado
  abre: "09:00",
  fecha: "19:00",
  intervaloMinutos: 30,             // de quanto em quanto tempo começa um horário
  diasParaAgendar: 21,              // até quantos dias à frente o cliente pode marcar
  servicos: [
    { nome: "Corte feminino", preco: 80, duracao: 60 },
    { nome: "Corte masculino", preco: 45, duracao: 30 },
    { nome: "Escova", preco: 60, duracao: 45 },
    { nome: "Coloração", preco: 180, duracao: 120 },
    { nome: "Manicure e pedicure", preco: 70, duracao: 60 },
    { nome: "Design de sobrancelha", preco: 40, duracao: 30 },
  ],`,
  css: String.raw`
.servico { text-align: left; border: 1px solid var(--linha); border-radius: 12px; background: var(--card); padding: 12px 14px; cursor: pointer; font: inherit; color: inherit; }
.servico.on { border-color: var(--cor); box-shadow: 0 0 0 2px color-mix(in srgb, var(--cor) 30%, transparent); }
.servico strong { display: block; }
.dias { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 6px; }
.dia { min-width: 64px; text-align: center; padding: 8px 6px; border-radius: 12px; border: 1px solid var(--linha); background: var(--card); cursor: pointer; font: inherit; color: inherit; }
.dia b { display: block; font-size: 18px; }
.dia.on { background: var(--cor); color: var(--cor-txt); border-color: var(--cor); }
.horas { display: flex; flex-wrap: wrap; gap: 8px; }
.passo { display: inline-flex; width: 24px; height: 24px; border-radius: 50%; background: var(--cor); color: var(--cor-txt); font-size: 13px; align-items: center; justify-content: center; margin-right: 6px; }
`,
  body: String.raw`
<header class="topo"><div class="wrap">
  <h1 data-negocio></h1>
  <p id="descricao"></p>
</div></header>
<main class="wrap">
  <section class="card">
    <h2><span class="passo">1</span>Escolha o serviço</h2>
    <div class="grid" id="servicos"></div>
  </section>
  <section class="card">
    <h2><span class="passo">2</span>Escolha o dia</h2>
    <div class="dias" id="dias"></div>
  </section>
  <section class="card">
    <h2><span class="passo">3</span>Escolha o horário</h2>
    <div class="horas" id="horas"><span class="muted">Escolha um dia para ver os horários livres.</span></div>
  </section>
  <section class="card">
    <h2><span class="passo">4</span>Seus dados</h2>
    <form id="form">
      <label for="nome">Nome</label>
      <input id="nome" required maxlength="80" autocomplete="name">
      <label for="telefone">WhatsApp</label>
      <input id="telefone" required inputmode="tel" placeholder="(11) 99999-0000" autocomplete="tel">
      <label for="obs">Observação (opcional)</label>
      <textarea id="obs" maxlength="300"></textarea>
      <p class="muted small" id="resumo"></p>
      <button class="btn block" id="enviar" type="submit">Confirmar agendamento</button>
      <div id="msg" class="msg" hidden></div>
    </form>
  </section>
  <section class="card" id="sucesso" hidden>
    <h2>Agendamento recebido ✓</h2>
    <p id="sucessoTexto"></p>
    <a class="btn zap" id="zap" target="_blank" rel="noopener">Avisar o salão pelo WhatsApp</a>
    <button class="btn sec" id="novo" type="button">Fazer outro agendamento</button>
  </section>
  <p class="rodape muted small" id="endereco"></p>
</main>`,
  script: String.raw`
var escolha = { servico: null, dia: null, hora: null };
var ocupados = {}; // "AAAA-MM-DD HH:MM" → true
var NOMES_DIA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

$("#descricao").textContent = CONFIG.descricao;
$("#endereco").textContent = CONFIG.endereco ? "📍 " + CONFIG.endereco : "";

function minutos(hhmm) { var p = hhmm.split(":"); return Number(p[0]) * 60 + Number(p[1]); }
function hhmm(min) { return String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0"); }

function desenharServicos() {
  $("#servicos").innerHTML = CONFIG.servicos.map(function (s, i) {
    return '<button type="button" class="servico' + (escolha.servico === i ? " on" : "") + '" data-i="' + i + '">' +
      "<strong>" + esc(s.nome) + "</strong><span class=\"muted small\">" + brl(s.preco) + " · " + s.duracao + " min</span></button>";
  }).join("");
}
$("#servicos").addEventListener("click", function (e) {
  var b = e.target.closest("[data-i]"); if (!b) return;
  escolha.servico = Number(b.dataset.i); escolha.hora = null;
  desenharServicos(); desenharHoras(); resumo();
});

function proximosDias() {
  var lista = [], d = new Date();
  for (var i = 0; i < CONFIG.diasParaAgendar; i++) {
    var x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    if (CONFIG.diasAbertos.indexOf(x.getDay()) >= 0) lista.push(x);
  }
  return lista;
}
function desenharDias() {
  $("#dias").innerHTML = proximosDias().map(function (x) {
    var iso = hojeISO(x);
    return '<button type="button" class="dia' + (escolha.dia === iso ? " on" : "") + '" data-d="' + iso + '">' +
      NOMES_DIA[x.getDay()] + "<b>" + x.getDate() + "</b>" + String(x.getMonth() + 1).padStart(2, "0") + "</button>";
  }).join("");
}
$("#dias").addEventListener("click", function (e) {
  var b = e.target.closest("[data-d]"); if (!b) return;
  escolha.dia = b.dataset.d; escolha.hora = null;
  desenharDias(); desenharHoras(); resumo();
});

/** Um horário está livre se nenhum intervalo do serviço escolhido já foi tomado. */
function livre(dia, inicio, duracao) {
  for (var m = inicio; m < inicio + duracao; m += CONFIG.intervaloMinutos) if (ocupados[dia + " " + hhmm(m)]) return false;
  return true;
}
function desenharHoras() {
  var alvo = $("#horas");
  if (!escolha.dia) { alvo.innerHTML = '<span class="muted">Escolha um dia para ver os horários livres.</span>'; return; }
  var dur = escolha.servico == null ? CONFIG.intervaloMinutos : CONFIG.servicos[escolha.servico].duracao;
  var agora = new Date(), hoje = hojeISO(agora), agoraMin = agora.getHours() * 60 + agora.getMinutes();
  var html = "";
  for (var m = minutos(CONFIG.abre); m + dur <= minutos(CONFIG.fecha); m += CONFIG.intervaloMinutos) {
    var passado = escolha.dia === hoje && m <= agoraMin;
    var ok = !passado && livre(escolha.dia, m, dur);
    html += '<button type="button" class="chip' + (escolha.hora === hhmm(m) ? " on" : "") + '" data-h="' + hhmm(m) + '"' + (ok ? "" : " disabled") + ">" + hhmm(m) + "</button>";
  }
  alvo.innerHTML = html || '<span class="muted">Sem horários neste dia.</span>';
}
$("#horas").addEventListener("click", function (e) {
  var b = e.target.closest("[data-h]"); if (!b || b.disabled) return;
  escolha.hora = b.dataset.h; desenharHoras(); resumo();
});

function resumo() {
  var s = CONFIG.servicos[escolha.servico];
  $("#resumo").textContent = s && escolha.dia && escolha.hora
    ? s.nome + " em " + dataBR(escolha.dia) + " às " + escolha.hora + " · " + brl(s.preco)
    : "Escolha serviço, dia e horário acima.";
}

async function carregarOcupados() {
  try {
    var lista = await dohko.listar("publico_horarios");
    ocupados = {};
    lista.forEach(function (r) { ocupados[r.data + " " + r.hora] = true; });
  } catch (e) {
    aviso("#msg", e.message, "info");
  }
  desenharHoras();
}

$("#form").addEventListener("submit", async function (e) {
  e.preventDefault();
  var s = CONFIG.servicos[escolha.servico];
  var nome = $("#nome").value.trim(), tel = $("#telefone").value.trim();
  if (!s || !escolha.dia || !escolha.hora) return aviso("#msg", "Escolha serviço, dia e horário.", "erro");
  if (!nome) return aviso("#msg", "Informe seu nome.", "erro");
  if (!telefoneValido(tel)) return aviso("#msg", "Informe um WhatsApp com DDD.", "erro");
  var botao = $("#enviar"); botao.disabled = true; botao.textContent = "Enviando…"; aviso("#msg", "");
  try {
    await carregarOcupados();
    var inicio = minutos(escolha.hora);
    if (!livre(escolha.dia, inicio, s.duracao)) throw new Error("Esse horário acabou de ser ocupado. Escolha outro, por favor.");
    await dohko.enviar("agendamentos", {
      servico: s.nome, preco: s.preco, data: escolha.dia, hora: escolha.hora, duracao: s.duracao,
      nome: nome, telefone: tel, obs: $("#obs").value.trim(),
    });
    // só dia e hora vão para a lista pública (sem dados pessoais), para esconder o horário dos próximos clientes
    for (var m = inicio; m < inicio + s.duracao; m += CONFIG.intervaloMinutos) {
      await dohko.enviar("publico_horarios", { data: escolha.dia, hora: hhmm(m) });
    }
    var texto = "Olá! Acabei de agendar " + s.nome + " para " + dataBR(escolha.dia) + " às " + escolha.hora + ". Nome: " + nome + ".";
    $("#sucessoTexto").textContent = s.nome + " em " + dataBR(escolha.dia) + " às " + escolha.hora + ". Te esperamos!";
    $("#zap").href = dohko.whatsapp(CONFIG.whatsapp, texto);
    $("#form").hidden = true; $("#sucesso").hidden = false;
    $("#sucesso").scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    aviso("#msg", err.message, "erro");
    desenharHoras();
  } finally {
    botao.disabled = false; botao.textContent = "Confirmar agendamento";
  }
});
$("#novo").addEventListener("click", function () {
  escolha = { servico: null, dia: null, hora: null };
  $("#form").reset(); $("#form").hidden = false; $("#sucesso").hidden = true;
  desenharServicos(); desenharDias(); carregarOcupados(); resumo();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

desenharServicos(); desenharDias(); resumo(); carregarOcupados();
`,
});
