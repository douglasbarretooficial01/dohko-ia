import { page } from "./base.js";

/** Página de captação de contatos (leads): oferta, formulário com consentimento LGPD e origem da campanha. */
export const contatos = page({
  title: "Captação de contatos",
  config: String.raw`
  negocio: "Academia Corpo em Movimento",
  titulo: "Sua primeira semana de treino é por nossa conta",
  subtitulo: "Deixe seu contato e a gente agenda uma aula experimental grátis, no horário que for melhor para você.",
  cor: "#2e7d32",
  whatsapp: "11999990000",          // WhatsApp que atende os interessados, com DDD
  beneficios: [
    "Avaliação física grátis na primeira visita",
    "Professores acompanhando o treino o tempo todo",
    "Aberto de segunda a sábado, das 6h às 22h",
  ],
  interesses: ["Musculação", "Funcional", "Pilates", "Dança", "Ainda não sei"],
  botao: "Quero minha semana grátis",
  privacidade: "Usamos seu contato só para falar sobre esta oferta. Você pode pedir para sair da lista quando quiser.",`,
  css: String.raw`
.hero { display: grid; gap: 20px; grid-template-columns: 1.1fr 1fr; align-items: start; }
@media (max-width: 720px) { .hero { grid-template-columns: 1fr; } }
.hero h1 { font-size: 30px; line-height: 1.15; margin: 8px 0 10px; letter-spacing: -0.02em; }
.beneficios { list-style: none; padding: 0; margin: 16px 0 0; }
.beneficios li { padding: 6px 0 6px 28px; position: relative; }
.beneficios li::before { content: "✓"; position: absolute; left: 0; top: 5px; width: 20px; height: 20px; border-radius: 50%; background: var(--cor); color: var(--cor-txt); font-size: 12px; display: flex; align-items: center; justify-content: center; }
.selo { display: inline-block; background: color-mix(in srgb, var(--cor) 14%, var(--card)); color: var(--cor); font-weight: 700; font-size: 12px; padding: 4px 10px; border-radius: 999px; }
`,
  body: String.raw`
<main class="wrap">
  <div class="hero" style="margin-top:20px">
    <section>
      <span class="selo" data-negocio></span>
      <h1 id="titulo"></h1>
      <p class="muted" id="subtitulo"></p>
      <ul class="beneficios" id="beneficios"></ul>
    </section>
    <section class="card" style="margin-top:0">
      <form id="form" novalidate>
        <label for="nome">Nome</label>
        <input id="nome" required maxlength="80" autocomplete="name">
        <label for="telefone">WhatsApp</label>
        <input id="telefone" required inputmode="tel" placeholder="(11) 99999-0000" autocomplete="tel">
        <label for="email">E-mail (opcional)</label>
        <input id="email" type="email" maxlength="120" autocomplete="email">
        <label for="interesse">Tenho interesse em</label>
        <select id="interesse"></select>
        <label class="check" style="margin-top:12px"><input type="checkbox" id="aceite"> <span class="small" id="privacidade"></span></label>
        <button class="btn block" id="enviar" type="submit" style="margin-top:12px"></button>
        <div id="msg" class="msg" hidden></div>
      </form>
      <div id="sucesso" hidden>
        <h2>Recebemos seu contato ✓</h2>
        <p id="sucessoTexto"></p>
        <a class="btn zap block" id="zap" target="_blank" rel="noopener">Agilizar pelo WhatsApp</a>
      </div>
    </section>
  </div>
</main>`,
  script: String.raw`
$("#titulo").textContent = CONFIG.titulo;
$("#subtitulo").textContent = CONFIG.subtitulo;
$("#privacidade").textContent = CONFIG.privacidade;
$("#enviar").textContent = CONFIG.botao;
$("#beneficios").innerHTML = CONFIG.beneficios.map(function (b) { return "<li>" + esc(b) + "</li>"; }).join("");
$("#interesse").innerHTML = CONFIG.interesses.map(function (i) { return "<option>" + esc(i) + "</option>"; }).join("");

/** Origem da campanha: ?utm_source=instagram&utm_campaign=verao no link do anúncio. */
function origem() {
  var p = new URLSearchParams(location.search), o = {};
  ["utm_source", "utm_medium", "utm_campaign"].forEach(function (k) { if (p.get(k)) o[k] = p.get(k).slice(0, 60); });
  return o;
}

$("#form").addEventListener("submit", async function (e) {
  e.preventDefault();
  var nome = $("#nome").value.trim(), tel = $("#telefone").value.trim(), email = $("#email").value.trim();
  if (nome.length < 2) return aviso("#msg", "Informe seu nome.", "erro");
  if (!telefoneValido(tel)) return aviso("#msg", "Informe um WhatsApp com DDD.", "erro");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return aviso("#msg", "Confira o e-mail.", "erro");
  if (!$("#aceite").checked) return aviso("#msg", "Para continuar, marque que concorda em receber o contato.", "erro");
  var b = $("#enviar"); b.disabled = true; b.textContent = "Enviando…"; aviso("#msg", "");
  try {
    await dohko.enviar("contatos", Object.assign({
      nome: nome, telefone: tel, email: email, interesse: $("#interesse").value, consentimento_lgpd: new Date().toISOString(),
    }, origem()));
    $("#sucessoTexto").textContent = "Obrigado, " + nome.split(" ")[0] + "! Vamos falar com você pelo WhatsApp em breve.";
    $("#zap").href = dohko.whatsapp(CONFIG.whatsapp, "Olá! Me cadastrei na página e tenho interesse em " + $("#interesse").value + ". Meu nome é " + nome + ".");
    $("#form").hidden = true; $("#sucesso").hidden = false;
  } catch (err) {
    aviso("#msg", err.message, "erro");
  } finally {
    b.disabled = false; b.textContent = CONFIG.botao;
  }
});
`,
});
