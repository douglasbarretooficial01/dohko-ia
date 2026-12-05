import { page } from "./base.js";

/** Orçamentos: o prestador monta itens, desconto e validade; salva, imprime/PDF e manda pelo WhatsApp. */
export const orcamento = page({
  title: "Orçamentos",
  config: String.raw`
  negocio: "Silva Reformas e Manutenção",
  documento: "CNPJ 00.000.000/0001-00", // aparece no cabeçalho do orçamento
  cor: "#1f6feb",
  whatsapp: "11999990000",          // seu WhatsApp, com DDD
  email: "contato@silvareformas.com.br",
  validadeDias: 15,
  condicoes: "50% de entrada e 50% na entrega. Pix, cartão ou boleto.",
  pix: { chave: "", nome: "Silva Reformas", cidade: "Sao Paulo" }, // preencha a chave para mostrar o Pix da entrada
  sugestoes: [                      // itens que aparecem prontos para escolher
    { descricao: "Mão de obra (diária)", valor: 350 },
    { descricao: "Pintura de parede (m²)", valor: 28 },
    { descricao: "Instalação de tomada", valor: 80 },
    { descricao: "Visita técnica", valor: 120 },
  ],`,
  css: String.raw`
.itens input { padding: 8px 9px; }
.itens td { padding: 6px 4px; }
.itens .q { width: 70px; } .itens .v { width: 110px; }
.doc-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; border-bottom: 2px solid var(--cor); padding-bottom: 10px; margin-bottom: 12px; }
.x { background: none; border: 0; font-size: 18px; color: var(--muted); cursor: pointer; }
`,
  body: String.raw`
<header class="topo nao-imprimir"><div class="wrap">
  <h1>Orçamentos</h1>
  <p>Monte, salve, imprima em PDF e envie pelo WhatsApp.</p>
</div></header>
<main class="wrap">
  <section class="card">
    <div class="doc-head">
      <div><h2 style="margin:0" data-negocio></h2><div class="muted small" id="dadosEmpresa"></div></div>
      <div class="small" style="text-align:right"><strong>Orçamento <span id="numero"></span></strong><br>Emitido em <span id="emissao"></span><br>Válido até <span id="validade"></span></div>
    </div>
    <h3>Cliente</h3>
    <div class="grid">
      <div><label for="cliente">Nome ou empresa</label><input id="cliente" maxlength="100"></div>
      <div><label for="telefone">WhatsApp do cliente</label><input id="telefone" inputmode="tel" placeholder="(11) 99999-0000"></div>
    </div>
    <label for="servico">Descrição do serviço</label>
    <input id="servico" maxlength="160" placeholder="Ex.: pintura do apartamento, 2 quartos e sala">

    <h3 style="margin-top:18px">Itens</h3>
    <table class="itens"><thead><tr><th>Descrição</th><th class="q">Qtd</th><th class="v">Valor un.</th><th class="num">Total</th><th class="nao-imprimir"></th></tr></thead><tbody id="itens"></tbody></table>
    <div class="row nao-imprimir" style="margin-top:10px">
      <button class="btn sec sm" id="addItem" type="button">＋ Adicionar item</button>
      <select id="sugestoes" style="width:auto"><option value="">Itens prontos…</option></select>
    </div>
    <div class="row between" style="margin-top:14px">
      <label for="desconto" style="margin:0">Desconto (R$)</label>
      <input id="desconto" type="number" min="0" step="0.01" value="0" style="width:130px">
    </div>
    <p class="row between"><span class="muted">Subtotal</span><span id="subtotal"></span></p>
    <p class="row between"><strong>Total</strong><span class="total" id="total"></span></p>
    <label for="condicoes">Condições de pagamento</label>
    <textarea id="condicoes" maxlength="400"></textarea>
    <div id="blocoPix" class="pix" hidden><p class="small">Entrada de <strong id="valorEntrada"></strong> por Pix:</p><div class="qr" id="qr"></div><code id="codigoPix"></code></div>
  </section>
  <div class="row nao-imprimir" style="margin-top:16px">
    <button class="btn" id="salvar" type="button">Salvar orçamento</button>
    <a class="btn zap" id="zap" target="_blank" rel="noopener">Enviar no WhatsApp</a>
    <button class="btn sec" id="imprimir" type="button">Imprimir / PDF</button>
    <button class="btn sec" id="novo" type="button">Novo orçamento</button>
  </div>
  <div id="msg" class="msg nao-imprimir" hidden></div>
  <p class="muted small nao-imprimir">Os orçamentos salvos ficam no painel "Dados" da Dohko, de onde você exporta para o Excel.</p>
</main>`,
  script: String.raw`
var itens = [];
var numero = "";

$("#dadosEmpresa").innerHTML = [CONFIG.documento, CONFIG.email, CONFIG.whatsapp].filter(Boolean).map(esc).join(" · ");
CONFIG.sugestoes.forEach(function (s, i) {
  var o = document.createElement("option"); o.value = String(i); o.textContent = s.descricao + " - " + brl(s.valor); $("#sugestoes").appendChild(o);
});

function novo() {
  itens = [{ descricao: "", qtd: 1, valor: 0 }];
  numero = codigo("ORC");
  var hoje = new Date(), val = new Date(hoje.getTime() + CONFIG.validadeDias * 86400000);
  $("#numero").textContent = numero;
  $("#emissao").textContent = hoje.toLocaleDateString("pt-BR");
  $("#validade").textContent = val.toLocaleDateString("pt-BR");
  $("#cliente").value = ""; $("#telefone").value = ""; $("#servico").value = ""; $("#desconto").value = "0";
  $("#condicoes").value = CONFIG.condicoes;
  aviso("#msg", "");
  desenharItens();
}
function subtotal() { return itens.reduce(function (s, it) { return s + (Number(it.qtd) || 0) * (Number(it.valor) || 0); }, 0); }
function total() { return Math.max(0, Math.round((subtotal() - (Number($("#desconto").value) || 0)) * 100) / 100); }

function desenharItens() {
  $("#itens").innerHTML = itens.map(function (it, i) {
    return '<tr><td><input data-i="' + i + '" data-campo="descricao" value="' + esc(it.descricao) + '" maxlength="120" placeholder="Item ou serviço"></td>' +
      '<td><input data-i="' + i + '" data-campo="qtd" type="number" min="0" step="0.01" value="' + it.qtd + '"></td>' +
      '<td><input data-i="' + i + '" data-campo="valor" type="number" min="0" step="0.01" value="' + it.valor + '"></td>' +
      '<td class="num" id="t' + i + '">' + brl(it.qtd * it.valor) + "</td>" +
      '<td class="nao-imprimir"><button class="x" type="button" data-tirar="' + i + '" aria-label="Tirar item">×</button></td></tr>';
  }).join("");
  totais();
}
function totais() {
  itens.forEach(function (it, i) { var c = $("#t" + i); if (c) c.textContent = brl((Number(it.qtd) || 0) * (Number(it.valor) || 0)); });
  $("#subtotal").textContent = brl(subtotal());
  $("#total").textContent = brl(total());
  atualizarPix();
  $("#zap").href = dohko.whatsapp($("#telefone").value || CONFIG.whatsapp, textoWhatsapp());
}
function atualizarPix() {
  var entrada = Math.round(total() * 0.5 * 100) / 100;
  if (!CONFIG.pix.chave || entrada <= 0) { $("#blocoPix").hidden = true; return; }
  try {
    var cod = dohko.pix({ chave: CONFIG.pix.chave, nome: CONFIG.pix.nome, cidade: CONFIG.pix.cidade, valor: entrada, txid: numero.replace(/-/g, "") });
    $("#valorEntrada").textContent = brl(entrada);
    $("#codigoPix").textContent = cod;
    dohko.qrcode("#qr", cod, 180);
    $("#blocoPix").hidden = false;
  } catch (e) { $("#blocoPix").hidden = true; }
}
function textoWhatsapp() {
  var linhas = itens.filter(function (it) { return it.descricao; }).map(function (it) {
    return "• " + it.descricao + " (" + it.qtd + " × " + brl(it.valor) + ") = " + brl(it.qtd * it.valor);
  });
  var desc = Number($("#desconto").value) || 0;
  return "Olá" + ($("#cliente").value ? ", " + $("#cliente").value : "") + "! Segue o orçamento " + numero + " da " + CONFIG.negocio + ":\n" +
    ($("#servico").value ? $("#servico").value + "\n" : "") + linhas.join("\n") +
    (desc ? "\nDesconto: " + brl(desc) : "") + "\nTotal: " + brl(total()) +
    "\nVálido até " + $("#validade").textContent + ".\n" + $("#condicoes").value;
}

$("#itens").addEventListener("input", function (e) {
  var c = e.target.dataset; if (!c.campo) return;
  itens[Number(c.i)][c.campo] = c.campo === "descricao" ? e.target.value : Number(e.target.value) || 0;
  totais();
});
$("#itens").addEventListener("click", function (e) {
  var b = e.target.closest("[data-tirar]"); if (!b) return;
  itens.splice(Number(b.dataset.tirar), 1);
  if (!itens.length) itens.push({ descricao: "", qtd: 1, valor: 0 });
  desenharItens();
});
$("#addItem").addEventListener("click", function () { itens.push({ descricao: "", qtd: 1, valor: 0 }); desenharItens(); });
$("#sugestoes").addEventListener("change", function (e) {
  if (e.target.value === "") return;
  var s = CONFIG.sugestoes[Number(e.target.value)];
  var vazio = itens.findIndex(function (it) { return !it.descricao; });
  var novoItem = { descricao: s.descricao, qtd: 1, valor: s.valor };
  if (vazio >= 0) itens[vazio] = novoItem; else itens.push(novoItem);
  e.target.value = ""; desenharItens();
});
["#desconto", "#cliente", "#telefone", "#servico", "#condicoes"].forEach(function (s) { $(s).addEventListener("input", totais); });

$("#salvar").addEventListener("click", async function () {
  var validos = itens.filter(function (it) { return it.descricao && it.qtd > 0; });
  if (!$("#cliente").value.trim()) return aviso("#msg", "Informe o cliente.", "erro");
  if (!validos.length) return aviso("#msg", "Adicione pelo menos um item com descrição.", "erro");
  var b = $("#salvar"); b.disabled = true; b.textContent = "Salvando…";
  try {
    await dohko.enviar("orcamentos", {
      numero: numero, cliente: $("#cliente").value.trim(), telefone: $("#telefone").value.trim(), servico: $("#servico").value.trim(),
      itens: validos.map(function (it) { return it.qtd + "x " + it.descricao + " (" + brl(it.valor) + ")"; }).join("; "),
      subtotal: subtotal(), desconto: Number($("#desconto").value) || 0, total: total(),
      validade: $("#validade").textContent, condicoes: $("#condicoes").value.trim(), status: "enviado",
    });
    aviso("#msg", "Orçamento " + numero + " salvo ✓");
  } catch (err) {
    aviso("#msg", err.message, "erro");
  } finally {
    b.disabled = false; b.textContent = "Salvar orçamento";
  }
});
$("#imprimir").addEventListener("click", function () { window.print(); });
$("#novo").addEventListener("click", novo);

novo();
`,
});
