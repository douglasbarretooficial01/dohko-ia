import { page } from "./base.js";

/**
 * Controle de estoque da equipe: entradas, saídas, ajustes e alerta de estoque baixo.
 * Cada movimentação grava uma "foto" completa do estoque em publico_estoque (sem dados pessoais: nem nomes de quem lançou),
 * então o registro mais novo sempre tem o saldo atual e o histórico fica no painel Dados.
 */
export const estoque = page({
  title: "Controle de estoque",
  config: String.raw`
  negocio: "Mercadinho Bom Preço",
  cor: "#6d4c41",
  produtos: [                       // estoque inicial (usado só até a primeira movimentação)
    { sku: "ARZ5", nome: "Arroz tipo 1 - 5 kg", unidade: "un", minimo: 10, custo: 22.5, preco: 29.9, saldo: 24 },
    { sku: "FEJ1", nome: "Feijão carioca - 1 kg", unidade: "un", minimo: 15, custo: 6.8, preco: 9.49, saldo: 30 },
    { sku: "OLE9", nome: "Óleo de soja - 900 ml", unidade: "un", minimo: 12, custo: 5.9, preco: 7.99, saldo: 8 },
    { sku: "CAF5", nome: "Café torrado - 500 g", unidade: "un", minimo: 8, custo: 14.9, preco: 19.9, saldo: 15 },
    { sku: "ACU1", nome: "Açúcar refinado - 1 kg", unidade: "un", minimo: 10, custo: 3.9, preco: 5.49, saldo: 40 },
  ],
  motivos: { entrada: ["Compra de fornecedor", "Devolução de cliente"], saida: ["Venda", "Perda / vencido", "Uso interno"] },`,
  css: String.raw`
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.kpi { background: var(--card); border: 1px solid var(--linha); border-radius: 12px; padding: 14px; }
.kpi b { display: block; font-size: 22px; }
.baixo td:first-child { border-left: 3px solid var(--erro); }
.tag { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--erro-bg); color: var(--erro-txt); font-weight: 600; }
.tipos { display: flex; gap: 8px; margin-bottom: 4px; }
details summary { cursor: pointer; font-weight: 600; }
`,
  body: String.raw`
<header class="topo"><div class="wrap">
  <h1 data-negocio></h1>
  <p>Controle de estoque da equipe</p>
</div></header>
<main class="wrap">
  <div class="kpis" style="margin-top:16px">
    <div class="kpi"><span class="muted small">Produtos</span><b id="kProdutos">-</b></div>
    <div class="kpi"><span class="muted small">Abaixo do mínimo</span><b id="kBaixo">-</b></div>
    <div class="kpi"><span class="muted small">Estoque a preço de custo</span><b id="kCusto">-</b></div>
    <div class="kpi"><span class="muted small">Estoque a preço de venda</span><b id="kVenda">-</b></div>
  </div>

  <section class="card">
    <h2>Registrar movimentação</h2>
    <form id="form">
      <div class="tipos" id="tipos"></div>
      <div class="grid">
        <div><label for="produto">Produto</label><select id="produto"></select></div>
        <div><label for="qtd" id="rotuloQtd">Quantidade</label><input id="qtd" type="number" min="0" step="1" required></div>
        <div><label for="motivo">Motivo</label><select id="motivo"></select></div>
      </div>
      <button class="btn" id="salvar" type="submit" style="margin-top:12px">Salvar</button>
      <div id="msg" class="msg" hidden></div>
    </form>
  </section>

  <section class="card">
    <div class="row between"><h2 style="margin:0">Estoque atual</h2><input id="busca" placeholder="Buscar produto…" style="max-width:220px"></div>
    <table style="margin-top:10px"><thead><tr><th>Produto</th><th class="num">Saldo</th><th class="num">Mínimo</th><th class="num">Custo</th><th class="num">Venda</th></tr></thead><tbody id="tabela"></tbody></table>
  </section>

  <section class="card">
    <details>
      <summary>＋ Cadastrar produto novo</summary>
      <form id="formProduto" class="grid" style="margin-top:8px">
        <div><label for="pNome">Nome</label><input id="pNome" required maxlength="80"></div>
        <div><label for="pSku">Código</label><input id="pSku" required maxlength="20"></div>
        <div><label for="pUn">Unidade</label><input id="pUn" value="un" maxlength="6"></div>
        <div><label for="pMin">Estoque mínimo</label><input id="pMin" type="number" min="0" value="5"></div>
        <div><label for="pCusto">Custo (R$)</label><input id="pCusto" type="number" min="0" step="0.01" value="0"></div>
        <div><label for="pPreco">Preço de venda (R$)</label><input id="pPreco" type="number" min="0" step="0.01" value="0"></div>
        <div><label for="pSaldo">Quantidade atual</label><input id="pSaldo" type="number" min="0" value="0"></div>
        <div style="align-self:end"><button class="btn" id="salvarProduto" type="submit">Cadastrar</button></div>
      </form>
    </details>
  </section>

  <section class="card">
    <h2>Últimas movimentações</h2>
    <table><thead><tr><th>Quando</th><th>Produto</th><th>Movimento</th><th>Motivo</th></tr></thead><tbody id="historico"></tbody></table>
  </section>
  <p class="muted small">Quem tem o link deste app vê e lança no estoque: compartilhe só com a equipe. O histórico completo fica no painel "Dados" da Dohko, com exportação para o Excel.</p>
</main>`,
  script: String.raw`
var produtos = CONFIG.produtos.map(function (p) { return Object.assign({}, p); });
var historico = [];
var tipo = "saida";
var ROTULOS = { entrada: "⬆ Entrada", saida: "⬇ Saída", ajuste: "✎ Ajuste (contagem)" };

/** O registro mais novo traz a foto completa do estoque. */
async function carregar() {
  try {
    var lista = await dohko.listar("publico_estoque");
    if (lista.length && Array.isArray(lista[0].produtos)) produtos = lista[0].produtos;
    historico = lista.filter(function (r) { return r.mov; }).map(function (r) { return Object.assign({ quando: r.criadoEm }, r.mov); });
  } catch (e) {
    aviso("#msg", e.message, "info");
  }
  desenhar();
}

function desenhar() {
  var termo = $("#busca").value.trim().toLowerCase();
  var baixos = produtos.filter(function (p) { return p.saldo < p.minimo; });
  $("#kProdutos").textContent = produtos.length;
  $("#kBaixo").textContent = baixos.length;
  $("#kCusto").textContent = brl(produtos.reduce(function (s, p) { return s + p.saldo * (p.custo || 0); }, 0));
  $("#kVenda").textContent = brl(produtos.reduce(function (s, p) { return s + p.saldo * (p.preco || 0); }, 0));
  $("#tabela").innerHTML = produtos
    .filter(function (p) { return !termo || (p.nome + " " + p.sku).toLowerCase().indexOf(termo) >= 0; })
    .sort(function (a, b) { return (a.saldo < a.minimo ? 0 : 1) - (b.saldo < b.minimo ? 0 : 1) || a.nome.localeCompare(b.nome); })
    .map(function (p) {
      var baixo = p.saldo < p.minimo;
      return '<tr class="' + (baixo ? "baixo" : "") + '"><td>' + esc(p.nome) + ' <span class="muted small">' + esc(p.sku) + "</span>" + (baixo ? ' <span class="tag">repor</span>' : "") + "</td>" +
        '<td class="num"><strong>' + p.saldo + "</strong> " + esc(p.unidade) + '</td><td class="num">' + p.minimo + '</td><td class="num">' + brl(p.custo) + '</td><td class="num">' + brl(p.preco) + "</td></tr>";
    }).join("") || '<tr><td colspan="5" class="muted">Nenhum produto.</td></tr>';
  $("#historico").innerHTML = historico.slice(0, 30).map(function (m) {
    var sinal = m.tipo === "entrada" ? "+" : m.tipo === "saida" ? "−" : "= ";
    return "<tr><td class=\"small\">" + new Date(m.quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) + "</td><td>" + esc(m.produto || m.sku) + "</td><td>" + sinal + m.qtd +
      "</td><td>" + esc(m.motivo || "") + "</td></tr>";
  }).join("") || '<tr><td colspan="4" class="muted">Nada lançado ainda.</td></tr>';
  var atual = $("#produto").value;
  $("#produto").innerHTML = produtos.map(function (p) { return '<option value="' + esc(p.sku) + '">' + esc(p.nome) + " (" + p.saldo + ")</option>"; }).join("");
  if (atual) $("#produto").value = atual;
  desenharTipo();
}
function desenharTipo() {
  $("#tipos").innerHTML = Object.keys(ROTULOS).map(function (t) {
    return '<button type="button" class="chip' + (t === tipo ? " on" : "") + '" data-tipo="' + t + '">' + ROTULOS[t] + "</button>";
  }).join("");
  var motivos = tipo === "ajuste" ? ["Contagem / inventário"] : CONFIG.motivos[tipo];
  $("#motivo").innerHTML = motivos.map(function (m) { return "<option>" + esc(m) + "</option>"; }).join("");
  $("#rotuloQtd").textContent = tipo === "ajuste" ? "Quantidade contada" : "Quantidade";
}
$("#tipos").addEventListener("click", function (e) {
  var b = e.target.closest("[data-tipo]"); if (!b) return;
  tipo = b.dataset.tipo; desenharTipo();
});
$("#busca").addEventListener("input", desenhar);

async function gravar(mov, mudar) {
  await carregar(); // parte do saldo mais recente, caso outra pessoa tenha lançado agora
  var erro = mudar(produtos);
  if (erro) throw new Error(erro);
  await dohko.enviar("publico_estoque", { produtos: produtos, mov: mov });
  await carregar();
}

$("#form").addEventListener("submit", async function (e) {
  e.preventDefault();
  var sku = $("#produto").value, qtd = Math.floor(Number($("#qtd").value));
  if (!sku) return aviso("#msg", "Escolha um produto.", "erro");
  if (!(qtd >= 0) || (tipo !== "ajuste" && qtd === 0)) return aviso("#msg", "Informe a quantidade.", "erro");
  var b = $("#salvar"); b.disabled = true; b.textContent = "Salvando…"; aviso("#msg", "");
  try {
    var mov = { tipo: tipo, sku: sku, produto: "", qtd: qtd, motivo: $("#motivo").value };
    await gravar(
      mov,
      function (lista) {
        var p = lista.find(function (x) { return x.sku === sku; });
        if (!p) return "Produto não encontrado.";
        mov.produto = p.nome;
        if (tipo === "saida" && qtd > p.saldo) return "Saída maior que o saldo (" + p.saldo + " " + p.unidade + "). Confira ou faça um ajuste.";
        p.saldo = tipo === "entrada" ? p.saldo + qtd : tipo === "saida" ? p.saldo - qtd : qtd;
      },
    );
    aviso("#msg", "Lançado ✓ " + mov.produto);
    $("#qtd").value = "";
  } catch (err) {
    aviso("#msg", err.message, "erro");
  } finally {
    b.disabled = false; b.textContent = "Salvar";
  }
});

$("#formProduto").addEventListener("submit", async function (e) {
  e.preventDefault();
  var novo = {
    sku: $("#pSku").value.trim().toUpperCase(), nome: $("#pNome").value.trim(), unidade: $("#pUn").value.trim() || "un",
    minimo: Number($("#pMin").value) || 0, custo: Number($("#pCusto").value) || 0, preco: Number($("#pPreco").value) || 0, saldo: Math.floor(Number($("#pSaldo").value)) || 0,
  };
  if (!novo.sku || !novo.nome) return aviso("#msg", "Informe nome e código do produto.", "erro");
  var b = $("#salvarProduto"); b.disabled = true;
  try {
    await gravar({ tipo: "ajuste", sku: novo.sku, produto: novo.nome, qtd: novo.saldo, motivo: "Produto cadastrado" }, function (lista) {
      if (lista.some(function (x) { return x.sku === novo.sku; })) return "Já existe um produto com o código " + novo.sku + ".";
      lista.push(novo);
    });
    $("#formProduto").reset(); $("#pUn").value = "un";
    aviso("#msg", "Produto cadastrado ✓");
  } catch (err) {
    aviso("#msg", err.message, "erro");
  } finally {
    b.disabled = false;
  }
});

carregar();
`,
});
