import { page } from "./base.js";

/** Cardápio digital: cliente monta o pedido, paga por Pix (QR Code na tela) e avisa pelo WhatsApp. */
export const cardapio = page({
  title: "Cardápio e pedidos",
  config: String.raw`
  negocio: "Sabor da Casa",
  descricao: "Peça pelo celular e pague com Pix",
  cor: "#B34700",
  whatsapp: "11999990000",          // WhatsApp que recebe os pedidos, com DDD
  pix: {
    chave: "contato@sabordacasa.com.br", // sua chave Pix (CPF, CNPJ, e-mail, celular ou aleatória)
    nome: "Sabor da Casa",               // nome do recebedor, como aparece no banco
    cidade: "Sao Paulo",
  },
  entrega: true,                    // false = só retirada no balcão
  taxaEntrega: 7,
  pedidoMinimo: 25,
  categorias: [
    { nome: "Lanches", itens: [
      { nome: "X-Burguer", descricao: "Pão, hambúrguer 150 g, queijo e salada", preco: 26.9 },
      { nome: "X-Bacon", descricao: "Pão, hambúrguer 150 g, queijo, bacon e salada", preco: 31.9 },
      { nome: "Misto quente", descricao: "Pão de forma, presunto e queijo", preco: 14.5 },
    ]},
    { nome: "Pratos", itens: [
      { nome: "Prato feito", descricao: "Arroz, feijão, bife, salada e batata frita", preco: 29.9 },
      { nome: "Parmegiana de frango", descricao: "Com arroz e fritas", preco: 38.9 },
    ]},
    { nome: "Bebidas", itens: [
      { nome: "Refrigerante lata", descricao: "350 ml", preco: 6.5 },
      { nome: "Suco natural", descricao: "Laranja, limão ou maracujá - 500 ml", preco: 10 },
      { nome: "Água mineral", descricao: "500 ml", preco: 4 },
    ]},
  ],`,
  css: String.raw`
.cat { margin-top: 22px; }
.item { display: flex; gap: 12px; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid var(--linha); }
.item:last-child { border-bottom: 0; }
.qtd { display: inline-flex; align-items: center; gap: 8px; }
.qtd button { width: 32px; height: 32px; border-radius: 50%; border: 1px solid var(--linha); background: var(--card); font-size: 18px; cursor: pointer; color: var(--texto); }
.qtd b { min-width: 18px; text-align: center; }
.barra { position: sticky; bottom: 0; background: var(--card); border-top: 1px solid var(--linha); padding: 12px 16px; box-shadow: var(--sombra-alta); }
.barra .wrap { padding: 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.tipo { display: flex; gap: 8px; }
`,
  body: String.raw`
<header class="topo"><div class="wrap">
  <h1 data-negocio></h1>
  <p id="descricao"></p>
</div></header>
<main class="wrap" id="cardapio"></main>
<div class="barra" id="barra" hidden><div class="wrap">
  <div><span class="muted small" id="barraQtd"></span><div class="total" id="barraTotal"></div></div>
  <button class="btn" id="irCheckout" type="button">Ver pedido</button>
</div></div>

<main class="wrap" id="checkout" hidden>
  <button class="btn sec sm" id="voltar" type="button">← Voltar ao cardápio</button>
  <section class="card">
    <h2>Seu pedido</h2>
    <table><tbody id="itensPedido"></tbody></table>
    <p class="row between"><span class="muted">Subtotal</span><span id="subtotal"></span></p>
    <p class="row between" id="linhaTaxa"><span class="muted">Entrega</span><span id="taxa"></span></p>
    <p class="row between"><strong>Total</strong><span class="total" id="total"></span></p>
  </section>
  <section class="card">
    <h2>Entrega e contato</h2>
    <form id="form">
      <div class="tipo" id="tipo"></div>
      <label for="nome">Nome</label>
      <input id="nome" required maxlength="80" autocomplete="name">
      <label for="telefone">WhatsApp</label>
      <input id="telefone" required inputmode="tel" placeholder="(11) 99999-0000" autocomplete="tel">
      <div id="blocoEndereco">
        <label for="endereco">Endereço de entrega</label>
        <input id="endereco" maxlength="160" placeholder="Rua, número, bairro" autocomplete="street-address">
      </div>
      <label for="obs">Observações (opcional)</label>
      <textarea id="obs" maxlength="300" placeholder="Ex.: sem cebola, troco, ponto da carne"></textarea>
      <button class="btn block" id="enviar" type="submit">Fazer pedido e pagar com Pix</button>
      <div id="msg" class="msg" hidden></div>
    </form>
  </section>
</main>

<main class="wrap" id="pagamento" hidden>
  <section class="card pix">
    <h2>Pedido <span id="numPedido"></span> recebido ✓</h2>
    <p>Pague <strong id="valorPix"></strong> com Pix para confirmar:</p>
    <div class="qr" id="qr"></div>
    <code id="codigoPix"></code>
    <div class="row" style="justify-content:center">
      <button class="btn" id="copiarPix" type="button">Copiar código Pix</button>
      <a class="btn zap" id="zap" target="_blank" rel="noopener">Enviar comprovante no WhatsApp</a>
    </div>
    <p class="muted small">Abra o app do seu banco, escolha Pix → "Pix copia e cola" ou leia o QR Code.</p>
    <button class="btn sec" id="novoPedido" type="button">Fazer outro pedido</button>
  </section>
</main>`,
  script: String.raw`
var carrinho = {}; // "c-i" → quantidade
var tipo = CONFIG.entrega ? "entrega" : "retirada";
$("#descricao").textContent = CONFIG.descricao;

function itemPorChave(k) { var p = k.split("-"); return CONFIG.categorias[Number(p[0])].itens[Number(p[1])]; }
function linhas() {
  return Object.keys(carrinho).filter(function (k) { return carrinho[k] > 0; }).map(function (k) {
    var it = itemPorChave(k); return { nome: it.nome, preco: it.preco, qtd: carrinho[k], total: Math.round(it.preco * carrinho[k] * 100) / 100 };
  });
}
function subtotal() { return linhas().reduce(function (s, l) { return s + l.total; }, 0); }
function taxa() { return tipo === "entrega" ? Number(CONFIG.taxaEntrega || 0) : 0; }
function total() { return Math.round((subtotal() + taxa()) * 100) / 100; }

function desenharCardapio() {
  $("#cardapio").innerHTML = CONFIG.categorias.map(function (c, ci) {
    return '<section class="cat"><h2>' + esc(c.nome) + '</h2><div class="card" style="margin-top:0">' + c.itens.map(function (it, ii) {
      var k = ci + "-" + ii, q = carrinho[k] || 0;
      return '<div class="item"><div><strong>' + esc(it.nome) + '</strong><div class="muted small">' + esc(it.descricao || "") + "</div><div>" + brl(it.preco) + "</div></div>" +
        '<div class="qtd">' + (q ? '<button type="button" data-menos="' + k + '" aria-label="Tirar">−</button><b>' + q + "</b>" : "") +
        '<button type="button" data-mais="' + k + '" aria-label="Adicionar">+</button></div></div>';
    }).join("") + "</div></section>";
  }).join("");
  var n = linhas().reduce(function (s, l) { return s + l.qtd; }, 0);
  $("#barra").hidden = n === 0;
  $("#barraQtd").textContent = n + (n === 1 ? " item" : " itens");
  $("#barraTotal").textContent = brl(subtotal());
}
$("#cardapio").addEventListener("click", function (e) {
  var mais = e.target.closest("[data-mais]"), menos = e.target.closest("[data-menos]");
  if (mais) carrinho[mais.dataset.mais] = (carrinho[mais.dataset.mais] || 0) + 1;
  else if (menos) carrinho[menos.dataset.menos] = Math.max(0, (carrinho[menos.dataset.menos] || 0) - 1);
  else return;
  desenharCardapio();
});

function desenharCheckout() {
  $("#itensPedido").innerHTML = linhas().map(function (l) {
    return "<tr><td>" + l.qtd + "× " + esc(l.nome) + '</td><td class="num">' + brl(l.total) + "</td></tr>";
  }).join("");
  $("#subtotal").textContent = brl(subtotal());
  $("#linhaTaxa").hidden = tipo !== "entrega";
  $("#taxa").textContent = brl(taxa());
  $("#total").textContent = brl(total());
  $("#blocoEndereco").hidden = tipo !== "entrega";
  $("#tipo").innerHTML = (CONFIG.entrega ? '<button type="button" class="chip' + (tipo === "entrega" ? " on" : "") + '" data-tipo="entrega">🛵 Entrega</button>' : "") +
    '<button type="button" class="chip' + (tipo === "retirada" ? " on" : "") + '" data-tipo="retirada">🏪 Retirar no local</button>';
}
$("#tipo").addEventListener("click", function (e) {
  var b = e.target.closest("[data-tipo]"); if (!b) return;
  tipo = b.dataset.tipo; desenharCheckout();
});
function mostrar(tela) {
  ["cardapio", "checkout", "pagamento"].forEach(function (t) { $("#" + t).hidden = t !== tela; });
  $("#barra").hidden = tela !== "cardapio" || linhas().length === 0;
  window.scrollTo({ top: 0 });
}
$("#irCheckout").addEventListener("click", function () { desenharCheckout(); mostrar("checkout"); });
$("#voltar").addEventListener("click", function () { desenharCardapio(); mostrar("cardapio"); });

$("#form").addEventListener("submit", async function (e) {
  e.preventDefault();
  var nome = $("#nome").value.trim(), tel = $("#telefone").value.trim(), end = $("#endereco").value.trim();
  if (!linhas().length) return aviso("#msg", "Seu pedido está vazio.", "erro");
  if (subtotal() < Number(CONFIG.pedidoMinimo || 0)) return aviso("#msg", "O pedido mínimo é " + brl(CONFIG.pedidoMinimo) + ".", "erro");
  if (!nome) return aviso("#msg", "Informe seu nome.", "erro");
  if (!telefoneValido(tel)) return aviso("#msg", "Informe um WhatsApp com DDD.", "erro");
  if (tipo === "entrega" && end.length < 8) return aviso("#msg", "Informe o endereço de entrega.", "erro");
  var botao = $("#enviar"); botao.disabled = true; botao.textContent = "Enviando…"; aviso("#msg", "");
  try {
    var num = codigo("PED"), valor = total();
    await dohko.enviar("pedidos", {
      numero: num, nome: nome, telefone: tel, tipo: tipo, endereco: tipo === "entrega" ? end : "",
      itens: linhas().map(function (l) { return l.qtd + "x " + l.nome; }).join(", "),
      subtotal: subtotal(), taxa_entrega: taxa(), total: valor, obs: $("#obs").value.trim(), pagamento: "Pix",
    });
    var codigoPix = dohko.pix({ chave: CONFIG.pix.chave, nome: CONFIG.pix.nome, cidade: CONFIG.pix.cidade, valor: valor, txid: num.replace(/-/g, "") });
    $("#numPedido").textContent = num;
    $("#valorPix").textContent = brl(valor);
    $("#codigoPix").textContent = codigoPix;
    dohko.qrcode("#qr", codigoPix, 220);
    $("#copiarPix").onclick = function () { copiar(codigoPix, $("#copiarPix")); };
    var texto = "Olá! Fiz o pedido " + num + " (" + tipo + "):\n" +
      linhas().map(function (l) { return "• " + l.qtd + "x " + l.nome + " - " + brl(l.total); }).join("\n") +
      "\nTotal: " + brl(valor) + "\nNome: " + nome + (tipo === "entrega" ? "\nEndereço: " + end : "") + "\nVou mandar o comprovante do Pix.";
    $("#zap").href = dohko.whatsapp(CONFIG.whatsapp, texto);
    mostrar("pagamento");
  } catch (err) {
    aviso("#msg", err.message, "erro");
  } finally {
    botao.disabled = false; botao.textContent = "Fazer pedido e pagar com Pix";
  }
});
$("#novoPedido").addEventListener("click", function () {
  carrinho = {}; $("#form").reset(); desenharCardapio(); mostrar("cardapio");
});

desenharCardapio();
`,
});
