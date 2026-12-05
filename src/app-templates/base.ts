/**
 * Peças comuns dos modelos de app prontos.
 * Cada modelo vira UM arquivo HTML completo (igual ao que o construtor gera), com:
 * - `const CONFIG = { ... }` logo no topo, para o dono trocar nome, chave Pix, WhatsApp etc.;
 * - CSS e funções de apoio embutidos (o app não depende de nada além do window.dohko).
 * Atenção ao escrever modelos: o JavaScript fica dentro de String.raw, então nada de crases nem "${".
 */

export interface TemplatePage {
  title: string;
  /** Corpo do objeto CONFIG (sem as chaves de fora), já com comentários em português. */
  config: string;
  css?: string;
  body: string;
  script: string;
}

const BASE_CSS = String.raw`
:root { --cor: #e8702a; --fundo: #fbf6ef; --texto: #2b2420; --muted: #7a6f66; --linha: #eadfd2; --card: #ffffff; --ok: #1f7a4d; --erro: #b42318; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; background: var(--fundo); color: var(--texto); line-height: 1.45; -webkit-font-smoothing: antialiased; }
.wrap { max-width: 820px; margin: 0 auto; padding: 20px 16px 48px; }
.topo { background: var(--cor); color: #fff; }
.topo .wrap { padding-top: 22px; padding-bottom: 22px; }
.topo h1 { margin: 0; font-size: 24px; letter-spacing: -0.01em; }
.topo p { margin: 4px 0 0; opacity: .92; }
h2 { font-size: 18px; margin: 0 0 12px; }
h3 { font-size: 16px; margin: 0 0 8px; }
.card { background: var(--card); border: 1px solid var(--linha); border-radius: 14px; padding: 18px; margin-top: 16px; box-shadow: 0 1px 2px rgba(0,0,0,.03); }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.between { justify-content: space-between; }
.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
label { display: block; font-size: 13px; font-weight: 600; margin: 10px 0 4px; }
input, select, textarea { width: 100%; font: inherit; padding: 10px 12px; border: 1px solid var(--linha); border-radius: 10px; background: #fff; color: var(--texto); }
input:focus, select:focus, textarea:focus { outline: 2px solid color-mix(in srgb, var(--cor) 35%, transparent); border-color: var(--cor); }
textarea { min-height: 80px; resize: vertical; }
.check { display: flex; gap: 8px; align-items: flex-start; font-weight: 400; }
.check input { width: auto; margin-top: 3px; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font: inherit; font-weight: 600; border: 0; border-radius: 10px; padding: 11px 16px; background: var(--cor); color: #fff; cursor: pointer; text-decoration: none; }
.btn:disabled { opacity: .55; cursor: wait; }
.btn.sec { background: #fff; color: var(--texto); border: 1px solid var(--linha); }
.btn.zap { background: #1fa855; }
.btn.sm { padding: 7px 11px; font-size: 13px; }
.btn.block { width: 100%; }
.chip { display: inline-block; padding: 8px 12px; border-radius: 999px; border: 1px solid var(--linha); background: #fff; cursor: pointer; font: inherit; font-size: 14px; color: var(--texto); }
.chip.on { background: var(--cor); border-color: var(--cor); color: #fff; }
.chip:disabled { opacity: .4; cursor: not-allowed; text-decoration: line-through; }
.msg { margin-top: 12px; padding: 10px 12px; border-radius: 10px; font-size: 14px; }
.msg.ok { background: #e7f6ee; color: var(--ok); }
.msg.erro { background: #fdecea; color: var(--erro); }
.msg.info { background: #fff4e8; color: #8a4a12; }
.total { font-size: 22px; font-weight: 700; }
.pix { text-align: center; }
.pix .qr svg { width: 220px; height: 220px; }
.pix code { display: block; word-break: break-all; font-size: 12px; background: #f6f1ea; padding: 10px; border-radius: 8px; margin: 10px 0; text-align: left; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--linha); vertical-align: top; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
.num { text-align: right; white-space: nowrap; }
.rodape { text-align: center; margin-top: 28px; }
[hidden] { display: none !important; }
@media print { .nao-imprimir { display: none !important; } body { background: #fff; } .card { border: 0; box-shadow: none; } }
`;

const BASE_JS = String.raw`
/* ---------- funções de apoio ---------- */
function $(sel) { return document.querySelector(sel); }
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function brl(v) { return Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
function soDigitos(s) { return String(s || "").replace(/\D/g, ""); }
function aviso(alvo, texto, tipo) {
  var e = typeof alvo === "string" ? $(alvo) : alvo;
  if (!e) return;
  e.className = "msg " + (tipo || "ok");
  e.textContent = texto || "";
  e.hidden = !texto;
}
function copiar(texto, botao) {
  function feito() {
    if (!botao) return;
    var antes = botao.textContent;
    botao.textContent = "Copiado ✓";
    setTimeout(function () { botao.textContent = antes; }, 1800);
  }
  function plano() {
    var t = document.createElement("textarea");
    t.value = texto; document.body.appendChild(t); t.select();
    try { document.execCommand("copy"); } catch (e) { /* sem área de transferência */ }
    t.remove(); feito();
  }
  try { navigator.clipboard.writeText(texto).then(feito, plano); } catch (e) { plano(); }
}
function telefoneValido(t) { var d = soDigitos(t); return d.length >= 10 && d.length <= 13; }
function hojeISO(d) {
  d = d || new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function dataBR(iso) { var p = String(iso).split("-"); return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : iso; }
function codigo(prefixo) {
  var d = new Date();
  return prefixo + "-" + String(d.getDate()).padStart(2, "0") + String(d.getMonth() + 1).padStart(2, "0") + "-" +
    Math.random().toString(36).slice(2, 6).toUpperCase();
}
document.documentElement.style.setProperty("--cor", CONFIG.cor || "#e8702a");
document.querySelectorAll("[data-negocio]").forEach(function (e) { e.textContent = CONFIG.negocio; });
if (CONFIG.negocio) document.title = CONFIG.negocio;
`;

export function page(p: TemplatePage): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title}</title>
<script>
/* ===== CONFIGURAÇÃO DO SEU NEGÓCIO: troque os valores abaixo (ou peça a mudança no chat da Dohko) ===== */
const CONFIG = {
${p.config.trim()}
};
</script>
<style>${BASE_CSS}${p.css ?? ""}</style>
</head>
<body>
${p.body.trim()}
<script>
${BASE_JS}
/* ---------- app ---------- */
${p.script.trim()}
</script>
</body>
</html>
`;
}
