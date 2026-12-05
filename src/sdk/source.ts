import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pixPayload } from "./pix.js";

/**
 * SDK que todo app do construtor recebe como window.dohko.
 * Roda dentro do app (origem isolada, sem cookies): fala com /apps/... e não com /api.
 */
let cached: string | null = null;

export function sdkSource(): string {
  if (cached) return cached;
  const require = createRequire(import.meta.url);
  const qr = readFileSync(require.resolve("qrcode-generator"), "utf8")
    // o arquivo termina com um export UMD; dentro do SDK basta a função local
    .replace(/\(function \(factory\)[\s\S]*$/, "");
  cached = `/* Dohko IA — SDK dos apps */
(function () {
  "use strict";
  ${qr}
  // tsx/esbuild (npm run dev) embrulha funções com __name(...) ao converter para texto; no build (tsc) isso não aparece
  var __name = function (f) { return f; };
  var pixPayload = ${pixPayload.toString()};
  var cfg = window.__DOHKO || {};
  var base = cfg.api || "";
  function req(method, path, body) {
    if (!base) return Promise.reject(new Error("Dados indisponíveis: abra o app pela Dohko IA ou pelo link publicado."));
    return fetch(base + path, {
      method: method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var msgs = {
            MUITOS_ENVIOS: "Muitos envios em pouco tempo. Tente de novo em um minuto.",
            DADOS_GRANDES_DEMAIS: "Os dados enviados são grandes demais.",
            LIMITE_DE_REGISTROS: "Este app atingiu o limite de registros.",
            COLECAO_PRIVADA: "Esta lista é privada: só o dono do app vê, no painel da Dohko.",
          };
          throw new Error(msgs[j.error] || "Não foi possível salvar agora. Tente de novo.");
        }
        return j;
      });
    });
  }
  function el(alvo) { return typeof alvo === "string" ? document.querySelector(alvo) : alvo; }
  window.dohko = {
    modo: cfg.mode === "live" ? "publicado" : "teste",
    /** Salva um registro (formulário, pedido, agendamento). Só o dono vê, no painel Dados da Dohko. */
    enviar: function (colecao, dados) { return req("POST", "/records/" + encodeURIComponent(colecao), { data: dados }); },
    /** Lista registros de uma coleção pública (nome começando com "publico_"), os mais novos primeiro. */
    listar: function (colecao) {
      return req("GET", "/records/" + encodeURIComponent(colecao)).then(function (j) {
        return (j.records || []).map(function (r) { var o = Object.assign({}, r.data); o.id = r.id; o.criadoEm = r.created_at; return o; });
      });
    },
    /** Código Pix "copia e cola" (sem taxa: cai direto na chave do lojista). */
    pix: function (o) { return pixPayload(o); },
    /** Desenha um QR Code (SVG) dentro do elemento. */
    qrcode: function (alvo, texto, tamanho) {
      var q = qrcode(0, "M"); q.addData(String(texto)); q.make();
      var n = q.getModuleCount(); var cell = Math.max(2, Math.floor((tamanho || 220) / (n + 8)));
      var e = el(alvo); if (e) e.innerHTML = q.createSvgTag({ cellSize: cell, margin: cell * 4, scalable: true });
      return e;
    },
    /** Link do WhatsApp com mensagem pronta. Número com DDD (o 55 do Brasil é colocado se faltar). */
    whatsapp: function (numero, mensagem) {
      var n = String(numero || "").replace(/\\D/g, "");
      if (n && n.length <= 11) n = "55" + n;
      return "https://wa.me/" + n + (mensagem ? "?text=" + encodeURIComponent(mensagem) : "");
    },
    abrirWhatsapp: function (numero, mensagem) { window.open(window.dohko.whatsapp(numero, mensagem), "_blank"); },
  };
})();
`;
  return cached;
}

/** Script que liga o app ao seu cofre de dados. Vai antes do HTML do app. */
export function sdkTags(api: string, mode: "test" | "live", sdkUrl = "/sdk.js") {
  const cfg = JSON.stringify({ api, mode }).replace(/</g, "\\u003c");
  return `<script>window.__DOHKO=${cfg};</script><script src="${sdkUrl}"></script>`;
}

/** Coloca o SDK logo depois de <head> (ou no começo, se não houver). */
export function injectSdk(html: string, tags: string) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tags);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + tags);
  return tags + html;
}
