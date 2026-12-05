/**
 * Chaves diretas da OpenAI e do Google Gemini (sem OpenRouter). O Claude direto fica em provider.ts.
 *
 * - OpenAI: chat pela API Responses (streaming, ferramenta web_search a US$ 0,01 por busca),
 *   imagens pela API de imagens (generations; edits quando há referência).
 * - Gemini: chat por streamGenerateContent (SSE, ferramenta google_search a US$ 0,014 por consulta),
 *   imagens por generateContent com responseModalities IMAGE.
 *
 * Nenhum dos dois informa o custo em US$: a rota calcula pelos tokens e pelo preço do catálogo
 * (imagens pelo estUSD), como já fazia com a Anthropic direto.
 */
import { IMAGE_GEN, type AspectRatio } from "./images.js";
import {
  approxInputTokens,
  approxTokens,
  decodeImage,
  msgText,
  ProviderError,
  type ChatMsg,
  type GeneratedImage,
  type ImageOptions,
  type ImageResult,
  type LLMProvider,
  type StreamOptions,
  type StreamResult,
} from "./provider.js";
import { mergeSources, WEB_SEARCH, type WebSource } from "./websearch.js";

/** Ferramenta web_search da OpenAI: US$ 10 por 1.000 buscas (os resultados entram como tokens de entrada). */
export const OPENAI_WEB_SEARCH_USD = 0.01;
/** Grounding com a Busca Google (Gemini 3 em diante): US$ 14 por 1.000 consultas, após 5.000 grátis por mês. */
export const GEMINI_WEB_SEARCH_USD = 0.014;

/** Lê um corpo SSE e devolve o JSON de cada linha "data:" (ignora comentários, "event:" e "[DONE]"). */
export async function* sseJson(body: ReadableStream<Uint8Array> | null): AsyncGenerator<any> {
  if (!body) return;
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        yield JSON.parse(data);
      } catch {
        /* linha incompleta ou não JSON: ignora */
      }
    }
  }
}

const dataUrl = (url: string) => url.match(/^data:([^;]+);base64,(.*)$/s);

async function failure(res: Response, label: string): Promise<never> {
  const body = await res.text().catch(() => "");
  throw new ProviderError(`${label} ${res.status}: ${body.slice(0, 300)}`, res.status);
}

// ---------------------------------------------------------------------------
// OpenAI direto
// ---------------------------------------------------------------------------

/** Converte as mensagens (formato chat) para o "input" da API Responses. */
export function toOpenAIResponses(messages: ChatMsg[]) {
  const instructions = messages.filter((m) => m.role === "system").map(msgText).join("\n\n");
  const input = messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      if (typeof m.content === "string" || m.role === "assistant") return { role: m.role, content: msgText(m) };
      return {
        role: m.role,
        content: m.content.map((p) => (p.type === "text" ? { type: "input_text", text: p.text } : { type: "input_image", image_url: p.image_url.url })),
      };
    });
  return { instructions, input };
}

/** Tamanho pedido à API de imagens da OpenAI para cada formato (1K, o degrau mais barato). */
export function openAIImageSize(aspect: AspectRatio) {
  const [w, h] = aspect.split(":").map(Number);
  return w === h ? "1024x1024" : w > h ? "1536x1024" : "1024x1536";
}

export class OpenAIProvider implements LLMProvider {
  name = "openai";
  webSearchUSD = OPENAI_WEB_SEARCH_USD;

  constructor(private apiKey: string, private baseUrl = "https://api.openai.com/v1") {}

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const { instructions, input } = toOpenAIResponses(opts.messages);
    const res = await fetch(`${this.baseUrl}/responses`, {
      method: "POST",
      signal: opts.signal,
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: opts.model,
        ...(instructions ? { instructions } : {}),
        input,
        stream: true,
        store: false, // a conversa fica só na Dohko
        ...(opts.maxTokens ? { max_output_tokens: opts.maxTokens } : {}),
        ...(opts.webSearch ? { tools: [{ type: "web_search" }] } : {}),
      }),
    });
    if (!res.ok || !res.body) await failure(res, "OpenAI");

    let output = "";
    let usage: { input_tokens?: number; output_tokens?: number } | null = null;
    let searches = 0;
    const sources: WebSource[] = [];
    for await (const ev of sseJson(res.body)) {
      if (ev.type === "error" || ev.type === "response.failed") {
        throw new ProviderError(`OpenAI: ${ev.error?.message ?? ev.response?.error?.message ?? ev.message ?? "erro"}`);
      }
      if (ev.type === "response.output_text.delta" && ev.delta) {
        output += ev.delta;
        onDelta(ev.delta);
      } else if (ev.type === "response.output_text.annotation.added" && ev.annotation?.type === "url_citation") {
        mergeSources(sources, [ev.annotation]);
      } else if (ev.type === "response.output_item.done" && ev.item?.type === "web_search_call") {
        if ((ev.item.action?.type ?? "search") === "search") searches++;
      } else if (ev.type === "response.completed" || ev.type === "response.incomplete") {
        usage = ev.response?.usage ?? usage;
        for (const item of ev.response?.output ?? []) {
          for (const c of item?.content ?? []) {
            const cites = (c?.annotations ?? []).filter((a: any) => a?.type === "url_citation");
            if (cites.length) mergeSources(sources, cites);
          }
        }
      }
    }
    const result: StreamResult = {
      inputTokens: usage?.input_tokens || approxInputTokens(opts.messages),
      outputTokens: usage?.output_tokens || approxTokens(output),
    };
    if (opts.webSearch) {
      result.webSearches = searches;
      result.webSearchCostUSD = searches * this.webSearchUSD;
      result.sources = sources;
    }
    return result;
  }

  async generateImage(opts: ImageOptions): Promise<ImageResult> {
    const size = openAIImageSize(opts.aspectRatio);
    const auth = { Authorization: `Bearer ${this.apiKey}` };
    let res: Response;
    if (opts.references?.length) {
      // edição: as referências vão como arquivos (multipart, campo image[])
      const form = new FormData();
      form.set("model", opts.model);
      form.set("prompt", opts.prompt);
      form.set("size", size);
      form.set("n", "1");
      opts.references.forEach((url, i) => {
        const m = dataUrl(url);
        if (!m) return;
        const ext = m[1].split("/")[1] ?? "png";
        form.append("image[]", new Blob([Buffer.from(m[2], "base64")], { type: m[1] }), `referencia-${i + 1}.${ext}`);
      });
      res = await fetch(`${this.baseUrl}/images/edits`, { method: "POST", signal: opts.signal, headers: auth, body: form });
    } else {
      res = await fetch(`${this.baseUrl}/images/generations`, {
        method: "POST",
        signal: opts.signal,
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ model: opts.model, prompt: opts.prompt, n: 1, size }),
      });
    }
    if (!res.ok) await failure(res, "OpenAI imagens");
    const json: any = await res.json();
    if (json.error) throw new ProviderError(`OpenAI imagens: ${json.error.message ?? "erro"}`);
    const mime = json.output_format ? `image/${json.output_format === "jpg" ? "jpeg" : json.output_format}` : undefined;
    const images = (Array.isArray(json.data) ? json.data : [])
      .map((d: any) => decodeImage(d?.b64_json, mime))
      .filter((x: GeneratedImage | null): x is GeneratedImage => !!x);
    return { images };
  }
}

// ---------------------------------------------------------------------------
// Google Gemini direto
// ---------------------------------------------------------------------------

type GeminiPart = { text: string } | { inline_data: { mime_type: string; data: string } } | { file_data: { file_uri: string } };

/** Converte as mensagens para o formato do Gemini (papéis user/model, instrução de sistema à parte). */
export function toGemini(messages: ChatMsg[]) {
  const system = messages.filter((m) => m.role === "system").map(msgText).join("\n\n");
  const contents: { role: "user" | "model"; parts: GeminiPart[] }[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const role = m.role === "assistant" ? "model" : "user";
    const parts: GeminiPart[] = (typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content)
      .map((p): GeminiPart | null => {
        if (p.type === "text") return p.text ? { text: p.text } : null;
        const d = dataUrl(p.image_url.url);
        return d ? { inline_data: { mime_type: d[1], data: d[2] } } : { file_data: { file_uri: p.image_url.url } };
      })
      .filter((p): p is GeminiPart => !!p);
    if (!parts.length) continue;
    const prev = contents.at(-1);
    if (prev && prev.role === role) prev.parts.push(...parts);
    else contents.push({ role, parts });
  }
  if (contents[0]?.role === "model") contents.unshift({ role: "user", parts: [{ text: "(início da conversa)" }] });
  return { system, contents };
}

export class GeminiProvider implements LLMProvider {
  name = "google";
  webSearchUSD = GEMINI_WEB_SEARCH_USD;

  constructor(private apiKey: string, private baseUrl = "https://generativelanguage.googleapis.com/v1beta") {}

  private headers() {
    return { "x-goog-api-key": this.apiKey, "Content-Type": "application/json" };
  }

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const { system, contents } = toGemini(opts.messages);
    const res = await fetch(`${this.baseUrl}/models/${encodeURIComponent(opts.model)}:streamGenerateContent?alt=sse`, {
      method: "POST",
      signal: opts.signal,
      headers: this.headers(),
      body: JSON.stringify({
        contents,
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        ...(opts.maxTokens ? { generationConfig: { maxOutputTokens: opts.maxTokens } } : {}),
        ...(opts.webSearch ? { tools: [{ google_search: {} }] } : {}),
      }),
    });
    if (!res.ok || !res.body) await failure(res, "Gemini");

    let output = "";
    let usage: any = null;
    const queries = new Set<string>();
    const sources: WebSource[] = [];
    for await (const ev of sseJson(res.body)) {
      if (ev.error) throw new ProviderError(`Gemini: ${ev.error.message ?? "erro"}`, ev.error.code);
      const cand = ev.candidates?.[0];
      for (const part of cand?.content?.parts ?? []) {
        if (part?.thought || typeof part?.text !== "string" || !part.text) continue; // resumo do raciocínio não vai para a pessoa
        output += part.text;
        onDelta(part.text);
      }
      const g = cand?.groundingMetadata;
      if (g) {
        for (const q of g.webSearchQueries ?? []) if (typeof q === "string" && q.trim()) queries.add(q.trim());
        const chunks = (g.groundingChunks ?? []).map((c: any) => c?.web).filter((w: any) => w?.uri);
        if (chunks.length) mergeSources(sources, chunks.map((w: any) => ({ url: w.uri, title: w.title })));
      }
      if (ev.usageMetadata) usage = ev.usageMetadata;
    }
    const result: StreamResult = {
      inputTokens: usage?.promptTokenCount || approxInputTokens(opts.messages),
      // tokens de raciocínio são cobrados como saída
      outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0) || approxTokens(output),
    };
    if (opts.webSearch) {
      result.webSearches = queries.size;
      result.webSearchCostUSD = queries.size * this.webSearchUSD;
      result.sources = sources;
    }
    return result;
  }

  async generateImage(opts: ImageOptions): Promise<ImageResult> {
    const refs = (opts.references ?? []).map(dataUrl).filter((m): m is RegExpMatchArray => !!m);
    const res = await fetch(`${this.baseUrl}/models/${encodeURIComponent(opts.model)}:generateContent`, {
      method: "POST",
      signal: opts.signal,
      headers: this.headers(),
      body: JSON.stringify({
        contents: [{ role: "user", parts: [...refs.map((m) => ({ inline_data: { mime_type: m[1], data: m[2] } })), { text: opts.prompt }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: opts.aspectRatio, imageSize: IMAGE_GEN.resolution } },
      }),
    });
    if (!res.ok) await failure(res, "Gemini imagens");
    const json: any = await res.json();
    if (json.error) throw new ProviderError(`Gemini imagens: ${json.error.message ?? "erro"}`);
    const images = (json.candidates?.[0]?.content?.parts ?? [])
      .map((p: any) => p?.inlineData ?? p?.inline_data)
      .filter(Boolean)
      .map((d: any) => decodeImage(d.data, d.mimeType ?? d.mime_type))
      .filter((x: GeneratedImage | null): x is GeneratedImage => !!x);
    return { images };
  }
}
