import { IMAGE_GEN, mockImagePng, type AspectRatio } from "./images.js";
import { ANTHROPIC_WEB_SEARCH_USD, mergeSources, OPENROUTER_WEB_ENGINES, WEB_SEARCH, type OpenRouterWebEngine, type WebSource } from "./websearch.js";

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatMsg {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

/** Texto de uma mensagem (ignora imagens). */
export const msgText = (m: ChatMsg) =>
  typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n");

/** Estimativa de tokens de entrada de uma conversa (texto + ~1.200 por imagem). */
export const approxInputTokens = (msgs: ChatMsg[]) =>
  msgs.reduce(
    (s, m) => s + approxTokens(msgText(m)) + (typeof m.content === "string" ? 0 : m.content.filter((p) => p.type === "image_url").length * 1_200),
    0,
  );

export interface StreamResult {
  inputTokens: number;
  outputTokens: number;
  /** Custo real em US$, quando o provedor informa (no OpenRouter já inclui a busca na web). */
  costUSD?: number;
  /** Buscas na web feitas nesta resposta. */
  webSearches?: number;
  /** Custo das buscas em US$ que NÃO está em costUSD (Anthropic direto cobra à parte). */
  webSearchCostUSD?: number;
  /** Fontes consultadas na web, sem repetição. */
  sources?: WebSource[];
  /** Modelo que de fato respondeu (ID do OpenRouter), quando o pedido caiu num modelo de reserva. */
  servedModel?: string;
}

export interface StreamOptions {
  model: string; // ID do modelo no provedor
  messages: ChatMsg[];
  maxTokens?: number;
  signal?: AbortSignal;
  /** Privacidade reforçada (Business): só provedores que não guardam nem treinam com os dados. */
  privacy?: boolean;
  /** Pesquisar na web antes de responder (preços, notícias, placares). */
  webSearch?: boolean;
}

export interface ImageOptions {
  model: string; // ID do modelo de imagem no provedor
  prompt: string;
  aspectRatio: AspectRatio;
  /** Imagens de referência (data URLs) para editar: foto enviada ou a imagem anterior. */
  references?: string[];
  signal?: AbortSignal;
  privacy?: boolean;
}

export interface GeneratedImage {
  data: Buffer;
  mime: string;
}

export interface ImageResult {
  images: GeneratedImage[];
  /** Custo real em US$ informado pelo provedor. */
  costUSD?: number;
}

export interface LLMProvider {
  name: string;
  /** Custo estimado de uma busca na web, em US$ (para estimar e reservar créditos). Sem valor = 0. */
  webSearchUSD?: number;
  stream(opts: StreamOptions, onDelta: (text: string) => void): Promise<StreamResult>;
  /** Gera imagens. Ausente = este provedor não gera imagens (Anthropic direto). */
  generateImage?(opts: ImageOptions): Promise<ImageResult>;
}

/** Lê uma imagem em base64 devolvida pelo provedor, recusando formatos fora da lista (ex.: SVG). */
export function decodeImage(b64: unknown, mime: unknown): GeneratedImage | null {
  if (typeof b64 !== "string" || !b64) return null;
  let type = typeof mime === "string" ? mime.toLowerCase() : "";
  const m = b64.match(/^data:([^;]+);base64,(.*)$/s);
  const data = Buffer.from(m ? m[2] : b64, "base64");
  if (m) type = m[1].toLowerCase();
  if (!type) type = sniffImage(data);
  if (!IMAGE_GEN.allowedMime.includes(type) || !data.length || data.length > IMAGE_GEN.maxBytes) return null;
  return { data, mime: type };
}

/** Descobre o formato pelos primeiros bytes (quando o provedor não informa). */
export function sniffImage(b: Buffer) {
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "";
}

export class ProviderError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

/** ~4 caracteres por token: suficiente para estimar quando o provedor não informa. */
export const approxTokens = (text: string) => Math.ceil(text.length / 4);

// ---------------------------------------------------------------------------
// OpenRouter: uma chave dá acesso a GPT, Claude, Gemini, Llama, DeepSeek etc.
// ---------------------------------------------------------------------------

export class OpenRouterProvider implements LLMProvider {
  name = "openrouter";
  webSearchUSD: number;

  constructor(
    private apiKey: string,
    private appUrl = "https://dohkotechnology.com.br",
    private baseUrl = "https://openrouter.ai/api/v1",
    private webEngine: OpenRouterWebEngine = "exa",
  ) {
    this.webSearchUSD = OPENROUTER_WEB_ENGINES[webEngine];
  }

  generateImage(opts: ImageOptions) {
    return openRouterImage(this.apiKey, this.appUrl, this.baseUrl, opts);
  }

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      signal: opts.signal,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": this.appUrl,
        "X-Title": "Dohko IA",
      },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        stream: true,
        max_tokens: opts.maxTokens,
        usage: { include: true },
        ...(opts.privacy ? { provider: { data_collection: "deny", zdr: true } } : {}),
        // busca na web pelo plugin do OpenRouter: o custo vem somado em usage.cost
        ...(opts.webSearch ? { plugins: [{ id: "web", engine: this.webEngine, max_results: WEB_SEARCH.maxResults }] } : {}),
      }),
    });
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => "");
      throw new ProviderError(`OpenRouter ${res.status}: ${body.slice(0, 300)}`, res.status);
    }

    let output = "";
    let usage: StreamResult | null = null;
    const sources: WebSource[] = [];
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue; // comentários ": OPENROUTER PROCESSING"
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let json: any;
        try {
          json = JSON.parse(data);
        } catch {
          continue;
        }
        if (json.error) throw new ProviderError(`OpenRouter: ${json.error.message ?? "erro"}`);
        // fontes da busca: anotações url_citation (no delta durante o streaming ou na mensagem final)
        const choice = json.choices?.[0];
        const annotations = [...(choice?.delta?.annotations ?? []), ...(choice?.message?.annotations ?? [])];
        if (annotations.length) mergeSources(sources, annotations.filter((a: any) => a?.type === "url_citation").map((a: any) => a.url_citation ?? {}));
        const delta = choice?.delta?.content;
        if (delta) {
          output += delta;
          onDelta(delta);
        }
        if (json.usage) {
          usage = {
            inputTokens: json.usage.prompt_tokens ?? 0,
            outputTokens: json.usage.completion_tokens ?? 0,
            costUSD: typeof json.usage.cost === "number" ? json.usage.cost : undefined,
          };
        }
      }
    }
    const result: StreamResult = usage ?? {
      inputTokens: approxInputTokens(opts.messages),
      outputTokens: approxTokens(output),
    };
    if (opts.webSearch) {
      result.webSearches = 1; // o plugin faz uma busca por pedido
      result.sources = sources;
      // sem o custo real do OpenRouter, a busca entra pela tabela
      if (result.costUSD == null) result.webSearchCostUSD = this.webSearchUSD;
    }
    return result;
  }
}


/** Geração de imagens pela API de imagens do OpenRouter, com a mesma chave do chat. */
export async function openRouterImage(apiKey: string, appUrl: string, baseUrl: string, opts: ImageOptions): Promise<ImageResult> {
  const res = await fetch(`${baseUrl}/images`, {
    method: "POST",
    signal: opts.signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": appUrl,
      "X-Title": "Dohko IA",
    },
    body: JSON.stringify({
      model: opts.model,
      prompt: opts.prompt,
      n: 1,
      resolution: IMAGE_GEN.resolution,
      aspect_ratio: opts.aspectRatio,
      // base64: a URL do OpenRouter expira em 24 h, e a imagem precisa ficar na conversa
      response_format: "b64_json",
      ...(opts.references?.length ? { input_references: opts.references.map((url) => ({ type: "image_url", image_url: { url } })) } : {}),
      ...(opts.privacy ? { provider: { data_collection: "deny", zdr: true } } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ProviderError(`OpenRouter imagens ${res.status}: ${body.slice(0, 300)}`, res.status);
  }
  const json: any = await res.json();
  if (json.error) throw new ProviderError(`OpenRouter imagens: ${json.error.message ?? "erro"}`);
  const images = (Array.isArray(json.data) ? json.data : [])
    .map((d: any) => decodeImage(d?.b64_json, d?.media_type))
    .filter((x: GeneratedImage | null): x is GeneratedImage => !!x);
  return { images, costUSD: typeof json.usage?.cost === "number" ? json.usage.cost : undefined };
}

// ---------------------------------------------------------------------------
// Anthropic direto: a Dohko responde com o Claude, sem intermediário.
// ---------------------------------------------------------------------------

/** Converte as mensagens (formato OpenAI) para a API de Mensagens da Anthropic. */
export function toAnthropic(messages: ChatMsg[]) {
  const system = messages.filter((m) => m.role === "system").map(msgText).join("\n\n");
  const out: { role: "user" | "assistant"; content: unknown[] }[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const parts =
      typeof m.content === "string"
        ? [{ type: "text", text: m.content }]
        : m.content.map((p) => {
            if (p.type === "text") return { type: "text", text: p.text };
            const data = p.image_url.url.match(/^data:([^;]+);base64,(.*)$/);
            return data
              ? { type: "image", source: { type: "base64", media_type: data[1], data: data[2] } }
              : { type: "image", source: { type: "url", url: p.image_url.url } };
          });
    const nonEmpty = parts.filter((p) => !(p.type === "text" && !(p as { text: string }).text));
    if (!nonEmpty.length) continue;
    // a API exige alternância usuário/assistente: junta mensagens seguidas do mesmo papel
    const prev = out.at(-1);
    if (prev && prev.role === m.role) prev.content.push(...nonEmpty);
    else out.push({ role: m.role, content: nonEmpty });
  }
  if (out[0]?.role === "assistant") out.unshift({ role: "user", content: [{ type: "text", text: "(início da conversa)" }] });
  return { system, messages: out };
}

export class AnthropicProvider implements LLMProvider {
  name = "anthropic";
  webSearchUSD = ANTHROPIC_WEB_SEARCH_USD;

  constructor(private apiKey: string, private baseUrl = "https://api.anthropic.com/v1") {}

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const { system, messages } = toAnthropic(opts.messages);
    const res = await fetch(`${this.baseUrl}/messages`, {
      method: "POST",
      signal: opts.signal,
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: opts.maxTokens ?? 8_000,
        ...(system ? { system } : {}),
        messages,
        stream: true,
        // ferramenta de busca do Claude (roda nos servidores da Anthropic, sem laço do nosso lado)
        ...(opts.webSearch ? { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: WEB_SEARCH.maxUses }] } : {}),
      }),
    });
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => "");
      throw new ProviderError(`Anthropic ${res.status}: ${body.slice(0, 300)}`, res.status);
    }

    let output = "";
    let input = 0;
    let outputTokens = 0;
    let gotUsage = false;
    let searches = 0;
    const sources: WebSource[] = [];
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue; // linhas "event: ..." repetem o tipo que já vem no JSON
        let json: any;
        try {
          json = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (json.type === "error") throw new ProviderError(`Anthropic: ${json.error?.message ?? "erro"}`);
        if (json.type === "message_start") {
          const u = json.message?.usage ?? {};
          input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
          outputTokens = u.output_tokens ?? 0;
          gotUsage = true;
        } else if (json.type === "content_block_start" && json.content_block?.type === "web_search_tool_result") {
          // sucesso = lista de resultados; erro = objeto com error_code (não interrompe a resposta)
          const results = json.content_block.content;
          if (Array.isArray(results)) mergeSources(sources, results.filter((r: any) => r?.type === "web_search_result"));
        } else if (json.type === "content_block_delta" && json.delta?.type === "citations_delta" && json.delta.citation?.url) {
          mergeSources(sources, [json.delta.citation]);
        } else if (json.type === "content_block_delta" && json.delta?.type === "text_delta" && json.delta.text) {
          output += json.delta.text;
          onDelta(json.delta.text);
        } else if (json.type === "message_delta" && json.usage) {
          outputTokens = json.usage.output_tokens ?? outputTokens;
          searches = json.usage.server_tool_use?.web_search_requests ?? searches;
          gotUsage = true;
        }
      }
    }
    const result: StreamResult = gotUsage
      ? { inputTokens: input || approxInputTokens(opts.messages), outputTokens: outputTokens || approxTokens(output) }
      : { inputTokens: approxInputTokens(opts.messages), outputTokens: approxTokens(output) };
    if (opts.webSearch) {
      result.webSearches = searches;
      result.webSearchCostUSD = searches * this.webSearchUSD; // a Anthropic cobra a busca à parte dos tokens
      result.sources = sources;
    }
    return result;
  }
}

// ---------------------------------------------------------------------------
// Modo simulado: roda sem chave nenhuma (desenvolvimento, demonstração, testes)
// ---------------------------------------------------------------------------

export class MockProvider implements LLMProvider {
  name = "mock";
  webSearchUSD = 0;

  constructor(private delayMs = 15) {}

  async generateImage(opts: ImageOptions): Promise<ImageResult> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs * 10));
    if (opts.signal?.aborted) throw new ProviderError("cancelado");
    return { images: [{ data: mockImagePng(opts.aspectRatio), mime: "image/png" }], costUSD: 0 };
  }

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const lastMsg = opts.messages.filter((m) => m.role === "user").at(-1);
    const last = lastMsg ? msgText(lastMsg) : "";
    const images = lastMsg && typeof lastMsg.content !== "string" ? lastMsg.content.filter((p) => p.type === "image_url").length : 0;
    const files = [...last.matchAll(/<arquivo nome="([^"]+)"/g)].map((m) => m[1]);
    const isBuild = opts.messages.some((m) => m.role === "system" && msgText(m).includes("[DOHKO_BUILDER]"));
    const question = last.replace(/<arquivo[\s\S]*?<\/arquivo>/g, "").trim();
    let text = isBuild ? mockApp(question) : mockAnswer(question, opts.model);
    const sources = opts.webSearch && !isBuild ? MOCK_SOURCES : undefined;
    if (sources) text += `\n\n**Busca na web (simulada):** com a chave configurada, a Dohko pesquisaria agora e citaria as fontes, como [${sources[0].title}](${sources[0].url}).`;
    if (!isBuild && (files.length || images)) {
      text += `\n\nRecebi ${files.length ? `os arquivos: ${files.join(", ")}` : ""}${files.length && images ? " e " : ""}${images ? `${images} imagem(ns)` : ""}.`;
    }
    const parts = text.match(/[\s\S]{1,24}/g) ?? [];
    for (const p of parts) {
      if (opts.signal?.aborted) break;
      onDelta(p);
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    }
    return {
      inputTokens: approxInputTokens(opts.messages),
      outputTokens: approxTokens(text),
      ...(sources ? { webSearches: 1, webSearchCostUSD: 0, sources } : {}),
    };
  }
}

const MOCK_SOURCES: WebSource[] = [
  { url: "https://www.bcb.gov.br/", title: "Banco Central do Brasil (exemplo)" },
  { url: "https://g1.globo.com/", title: "g1 (exemplo)" },
];

function mockAnswer(question: string, _model: string) {
  return [
    `**Modo simulado**: a IA da Dohko IA Online ainda não está ligada neste servidor (o administrador precisa configurar a chave de IA).`,
    "",
    `Você perguntou: _${question.slice(0, 200)}_`,
    "",
    "Aqui a Dohko IA responderia de verdade. Enquanto isso, esta resposta serve para testar:",
    "",
    "- o **streaming** palavra por palavra;",
    "- a **cobrança de créditos** pelo custo real;",
    "- o **roteador Dohko One**, que escolhe o modelo conforme a pergunta.",
  ].join("\n");
}

function mockApp(prompt: string) {
  const safe = prompt.replace(/[<>&"`$\\]/g, "").slice(0, 120);
  return [
    "Criei um app de exemplo com formulário que salva de verdade (veja na aba **Dados**) e pagamento por Pix.",
    "",
    "```html",
    `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>App Dohko</title>
<style>
  body{font-family:system-ui,sans-serif;margin:0;background:#0f172a;color:#e2e8f0;display:grid;place-items:center;min-height:100vh;padding:16px}
  .card{background:#1e293b;padding:28px;border-radius:16px;max-width:520px;width:100%;box-shadow:0 10px 40px #0006}
  h1{margin:0 0 6px;color:#fbbf24;font-size:22px} label{display:block;margin:12px 0 4px;font-size:14px;color:#94a3b8}
  input,textarea{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font:inherit}
  button{background:#fbbf24;border:0;padding:11px 18px;border-radius:8px;font-weight:700;cursor:pointer;margin-top:14px}
  button:disabled{opacity:.6} .msg{margin-top:12px;font-size:14px} .ok{color:#4ade80} .erro{color:#f87171}
  .pix{margin-top:22px;border-top:1px solid #334155;padding-top:16px;text-align:center} #qr{background:#fff;display:inline-block;padding:8px;border-radius:8px;width:180px}
  code{display:block;word-break:break-all;font-size:11px;color:#94a3b8;margin-top:8px}
</style>
</head>
<body>
  <div class="card">
    <h1>Fale com a gente</h1>
    <p style="margin:0;color:#94a3b8">Pedido: <em>${safe}</em> · modo simulado (a IA da Dohko ainda não está ligada neste servidor)</p>
    <form id="f">
      <label>Nome</label><input name="nome" required>
      <label>WhatsApp</label><input name="whatsapp" required placeholder="(11) 99999-9999">
      <label>Mensagem</label><textarea name="mensagem" rows="3"></textarea>
      <button id="b">Enviar</button>
      <div id="m" class="msg"></div>
    </form>
    <div class="pix">
      <strong>Pague com Pix</strong>
      <div><div id="qr"></div></div>
      <code id="codigo"></code>
      <button type="button" id="copiar">Copiar código Pix</button>
    </div>
  </div>
<script>
  const CONFIG = { chavePix: "contato@suaempresa.com.br", nome: "Sua Empresa", cidade: "Sao Paulo", valor: 49.9 };
  const f = document.getElementById("f"), b = document.getElementById("b"), m = document.getElementById("m");
  f.addEventListener("submit", async (e) => {
    e.preventDefault(); b.disabled = true; m.textContent = "Enviando…"; m.className = "msg";
    try {
      await dohko.enviar("contatos", Object.fromEntries(new FormData(f)));
      m.textContent = "Recebemos sua mensagem!"; m.className = "msg ok"; f.reset();
    } catch (err) { m.textContent = err.message; m.className = "msg erro"; }
    b.disabled = false;
  });
  const codigo = dohko.pix({ chave: CONFIG.chavePix, nome: CONFIG.nome, cidade: CONFIG.cidade, valor: CONFIG.valor });
  dohko.qrcode("#qr", codigo, 180);
  document.getElementById("codigo").textContent = codigo;
  document.getElementById("copiar").onclick = async () => { try { await navigator.clipboard.writeText(codigo); document.getElementById("copiar").textContent = "Copiado ✓"; } catch {} };
</script>
</body>
</html>`,
    "```",
  ].join("\n");
}
