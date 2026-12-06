import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GeminiProvider, OpenAIProvider, openAIImageSize, toGemini, toOpenAIResponses } from "../src/llm/direct.js";
import { DEFAULT_IMAGE_MODELS, mockImagePng } from "../src/llm/images.js";
import { DEFAULT_MODELS, resolveTierDefaults, TIER_DEFAULT } from "../src/llm/models.js";
import { ProviderError, type ImageOptions, type LLMProvider, type StreamOptions } from "../src/llm/provider.js";
import { backupOrder, directModelId, RoutedProvider, setupProviders, vendorOf } from "../src/llm/routing.js";

const PNG_B64 = mockImagePng("1:1").toString("base64");

// ---------------------------------------------------------------------------
// Catálogo e escolha de chave por modelo
// ---------------------------------------------------------------------------

describe("ID direto de cada modelo", () => {
  it("fornecedor pelo prefixo; Claude troca ponto por hífen; campo direct tem preferência", () => {
    expect(vendorOf("anthropic/claude-sonnet-5.5")).toBe("anthropic");
    expect(vendorOf("black-forest-labs/flux.2-pro")).toBeNull();
    expect(directModelId({ providerModel: "anthropic/claude-haiku-5.5" })).toBe("claude-haiku-5-5");
    expect(directModelId({ providerModel: "openai/gpt-6.1-terra" })).toBe("gpt-6.1-terra");
    expect(directModelId({ providerModel: "google/gemini-3.8-flash" })).toBe("gemini-3.8-flash");
    expect(directModelId({ providerModel: "google/gemini-3-pro-image", direct: "gemini-3-pro-image-preview" })).toBe("gemini-3-pro-image-preview");
    expect(directModelId({ providerModel: "recraft/recraft-v4.1-flash-v2" })).toBeNull();
  });

  it("nível sem o modelo padrão cai para outro disponível (só Claude = como era antes)", () => {
    const claude = DEFAULT_MODELS.filter((m) => m.vendor === "Anthropic");
    expect(resolveTierDefaults(claude, TIER_DEFAULT)).toEqual({ fast: "claude-haiku", balanced: "claude-sonnet", deep: "claude-sonnet", build: "claude-sonnet" });
    const gpt = DEFAULT_MODELS.filter((m) => m.vendor === "OpenAI");
    expect(resolveTierDefaults(gpt, TIER_DEFAULT)).toEqual({ fast: "gpt-luna", balanced: "gpt-terra", deep: "gpt-sol", build: "gpt-sol" });
    expect(resolveTierDefaults(DEFAULT_MODELS, TIER_DEFAULT)).toEqual(TIER_DEFAULT);
  });
});

describe("setupProviders: catálogo segue as chaves configuradas", () => {
  const run = (keys: Parameters<typeof setupProviders>[0]) => setupProviders(keys, DEFAULT_MODELS, DEFAULT_IMAGE_MODELS);

  it("sem chave nenhuma: modo simulado com tudo", () => {
    const s = run({});
    expect(s.provider.name).toBe("mock");
    expect(s.models).toHaveLength(DEFAULT_MODELS.length);
  });

  it("só Anthropic: só Claude, e imagens indisponíveis (menu continua, o chat explica)", () => {
    const s = run({ anthropicKey: "sk-ant-x" });
    expect(s.provider.name).toBe("anthropic");
    expect(s.models.map((m) => m.id)).toEqual(["claude-haiku", "claude-sonnet"]);
    expect(s.provider.generateImage).toBeUndefined();
    expect(s.imageModels).toHaveLength(DEFAULT_IMAGE_MODELS.length);
  });

  it("as três chaves diretas, sem OpenRouter: os 7 modelos de chat e as imagens da OpenAI e do Google", () => {
    const s = run({ anthropicKey: "a", openaiKey: "o", geminiKey: "g" });
    expect(s.provider.name).toBe("anthropic+openai+google");
    expect(s.models).toHaveLength(DEFAULT_MODELS.length);
    expect(s.imageModels.map((m) => m.id).sort()).toEqual(["gpt-image", "nano-banana", "nano-banana-pro"]);
    expect(s.provider.generateImage).toBeTypeOf("function");
    expect(s.provider.webSearchUSD).toBe(0.014); // estima pela busca mais cara
  });

  it("com OpenRouter junto: todos os modelos de imagem, e o direto vem antes do OpenRouter", () => {
    const s = run({ openaiKey: "o", openrouterKey: "sk-or-x" });
    expect(s.models).toHaveLength(DEFAULT_MODELS.length);
    expect(s.imageModels).toHaveLength(DEFAULT_IMAGE_MODELS.length);
    const r = s.provider as RoutedProvider;
    expect(r.routes("openai/gpt-6-luna").map((x) => [x.provider.name, x.model])).toEqual([
      ["openai", "gpt-6-luna"],
      ["openrouter", "openai/gpt-6-luna"],
    ]);
    expect(r.routes("anthropic/claude-sonnet-5.5").map((x) => x.provider.name)).toEqual(["openrouter"]);
    expect(r.routes("black-forest-labs/flux.2-pro", "image").map((x) => x.provider.name)).toEqual(["openrouter"]);
  });
});

// ---------------------------------------------------------------------------
// Troca automática de caminho
// ---------------------------------------------------------------------------

type Behavior = "ok" | "fail" | "fail-after-text" | "empty-image";
function fake(name: string, behavior: () => Behavior, calls: string[]): LLMProvider {
  return {
    name,
    webSearchUSD: 0.01,
    async stream(o: StreamOptions, onDelta) {
      calls.push(`${name}:${o.model}`);
      const b = behavior();
      if (b === "fail") throw new ProviderError(`${name} fora do ar`, 503);
      onDelta(`oi de ${name}`);
      if (b === "fail-after-text") throw new ProviderError(`${name} caiu no meio`);
      return { inputTokens: 10, outputTokens: 3 };
    },
    async generateImage(o: ImageOptions) {
      calls.push(`${name}:${o.model}`);
      const b = behavior();
      if (b === "fail") throw new ProviderError(`${name} fora do ar`, 500);
      return { images: b === "empty-image" ? [] : [{ data: Buffer.from("x"), mime: "image/png" }], costUSD: name === "openrouter" ? 0.02 : undefined };
    },
  };
}

describe("RoutedProvider: troca de caminho", () => {
  const models = [{ providerModel: "anthropic/claude-sonnet-5.5" }, { providerModel: "openai/gpt-image-2" }];
  let direct: Behavior = "ok";
  let calls: string[] = [];
  const fallbacks: string[] = [];
  const mk = () => {
    calls = [];
    return new RoutedProvider({
      direct: { anthropic: fake("anthropic", () => direct, calls), openai: fake("openai", () => direct, calls) },
      openrouter: fake("openrouter", () => "ok", calls),
      models,
      onFallback: (f) => fallbacks.push(`${f.from}->${f.to}`),
    });
  };
  const msgs: StreamOptions["messages"] = [{ role: "user", content: "oi" }];

  it("direto funcionando: nem toca no OpenRouter", async () => {
    direct = "ok";
    const p = mk();
    let out = "";
    await p.stream({ model: "anthropic/claude-sonnet-5.5", messages: msgs }, (t) => (out += t));
    expect(calls).toEqual(["anthropic:claude-sonnet-5-5"]);
    expect(out).toBe("oi de anthropic");
  });

  it("direto falha antes de responder: vai pelo OpenRouter com o ID dele", async () => {
    direct = "fail";
    const p = mk();
    let out = "";
    await p.stream({ model: "anthropic/claude-sonnet-5.5", messages: msgs }, (t) => (out += t));
    expect(calls).toEqual(["anthropic:claude-sonnet-5-5", "openrouter:anthropic/claude-sonnet-5.5"]);
    expect(out).toBe("oi de openrouter");
    expect(fallbacks.at(-1)).toBe("anthropic->openrouter");
  });

  it("falha depois de começar a responder: não troca (não duplica texto)", async () => {
    direct = "fail-after-text";
    const p = mk();
    await expect(p.stream({ model: "anthropic/claude-sonnet-5.5", messages: msgs }, () => {})).rejects.toThrow(/caiu no meio/);
    expect(calls).toEqual(["anthropic:claude-sonnet-5-5"]);
  });

  it("cancelado pela pessoa: não tenta de novo", async () => {
    direct = "fail";
    const p = mk();
    const ac = new AbortController();
    ac.abort();
    await expect(p.stream({ model: "anthropic/claude-sonnet-5.5", messages: msgs, signal: ac.signal }, () => {})).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(1);
  });

  it("sem caminho para o modelo: erro claro", async () => {
    const p = new RoutedProvider({ direct: { anthropic: fake("anthropic", () => "ok", []) }, models: [] });
    await expect(p.stream({ model: "openai/gpt-6-luna", messages: msgs }, () => {})).rejects.toMatchObject({ status: 503 });
  });

  it("imagem: falha ou volta vazia no direto, tenta o OpenRouter (que informa o custo real)", async () => {
    for (const b of ["fail", "empty-image"] as const) {
      direct = b;
      const p = mk();
      const r = await p.generateImage!({ model: "openai/gpt-image-2", prompt: "gato", aspectRatio: "1:1" });
      expect(calls).toEqual(["openai:gpt-image-2", "openrouter:openai/gpt-image-2"]);
      expect(r.costUSD).toBe(0.02);
    }
  });
});

// ---------------------------------------------------------------------------
// Servidor falso para OpenAI e Gemini
// ---------------------------------------------------------------------------

let server: Server;
let base = "";
let seen: { url: string; headers: Record<string, unknown>; body: string; contentType: string } | null = null;
let failStatus = 0;
const sse = (events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`);

beforeAll(async () => {
  server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts).toString("utf8");
      seen = { url: req.url ?? "", headers: req.headers, body, contentType: String(req.headers["content-type"] ?? "") };
      if (failStatus) {
        res.writeHead(failStatus, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "quota" } }));
      }
      const url = req.url ?? "";
      let chunks: string[] = [];
      if (url.endsWith("/responses")) {
        const web = JSON.parse(body).tools;
        chunks = sse([
          { type: "response.created", response: {} },
          ...(web ? [{ type: "response.output_item.done", item: { type: "web_search_call", action: { type: "search", queries: ["dólar hoje"] } } }] : []),
          { type: "response.output_text.delta", delta: "Olá" },
          { type: "response.output_text.delta", delta: ", Douglas" },
          ...(web ? [{ type: "response.output_text.annotation.added", annotation: { type: "url_citation", url: "https://www.bcb.gov.br/x", title: "BCB" } }] : []),
          { type: "response.completed", response: { usage: { input_tokens: 90, output_tokens: 6 }, output: [] } },
        ]);
        // um evento partido no meio
        const joined = chunks.join("");
        chunks = [joined.slice(0, 50), joined.slice(50)];
      } else if (url.includes(":streamGenerateContent")) {
        const web = JSON.parse(body).tools;
        chunks = sse([
          { candidates: [{ content: { role: "model", parts: [{ text: "pensando…", thought: true }, { text: "Olá" }] } }] },
          {
            candidates: [
              {
                content: { role: "model", parts: [{ text: ", Douglas" }] },
                ...(web
                  ? { groundingMetadata: { webSearchQueries: ["dólar hoje", "cotação dólar"], groundingChunks: [{ web: { uri: "https://g1.globo.com/a", title: "g1" } }] } }
                  : {}),
              },
            ],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 5, thoughtsTokenCount: 20 },
          },
        ]);
      } else if (url.endsWith("/images/generations") || url.endsWith("/images/edits")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }], output_format: "png" }));
      } else if (url.includes(":generateContent")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "aqui" }, { inlineData: { mimeType: "image/png", data: PNG_B64 } }] } }] }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      let i = 0;
      const tick = () => (i < chunks.length ? (res.write(chunks[i++]), setTimeout(tick, 3)) : res.end());
      tick();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server.close());

const convo: StreamOptions["messages"] = [
  { role: "system", content: "Seja breve." },
  { role: "assistant", content: "Oi!" },
  { role: "user", content: [{ type: "text", text: "veja" }, { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] },
];

describe("RoutedProvider: fornecedor travado não deixa o chat pensando para sempre", () => {
  const msgs: StreamOptions["messages"] = [{ role: "user", content: "oi" }];
  const models = [{ providerModel: "google/gemini-3.8-flash" }, { providerModel: "anthropic/claude-sonnet-5.5" }];
  const hang = (calls: string[]): LLMProvider => ({
    name: "google",
    async stream(o: StreamOptions) {
      calls.push(`google:${o.model}`);
      return new Promise<never>(() => {}); // nunca responde e ignora o cancelamento
    },
  });
  const ok = (name: string, calls: string[], text = `oi de ${name}`): LLMProvider => ({
    name,
    async stream(o: StreamOptions, onDelta) {
      calls.push(`${name}:${o.model}`);
      if (text) onDelta(text);
      return { inputTokens: 10, outputTokens: 3 };
    },
  });

  it("sem resposta no prazo: cancela e responde com o modelo de reserva de outro fornecedor", async () => {
    const calls: string[] = [];
    const fallbacks: string[] = [];
    const p = new RoutedProvider({
      direct: { google: hang(calls), anthropic: ok("anthropic", calls) },
      models,
      backupModels: ["anthropic/claude-sonnet-5.5"],
      timeouts: { firstChunkMs: 30 },
      onFallback: (f) => fallbacks.push(`${f.from}->${f.to}: ${f.error}`),
    });
    let out = "";
    const res = await p.stream({ model: "google/gemini-3.8-flash", messages: msgs }, (t) => (out += t));
    expect(out).toBe("oi de anthropic");
    expect(res.servedModel).toBe("anthropic/claude-sonnet-5.5");
    expect(calls).toEqual(["google:gemini-3.8-flash", "anthropic:claude-sonnet-5-5"]);
    expect(fallbacks[0]).toMatch(/^google->anthropic .*sem resposta/);

    // o caminho que travou vai para o fim da fila: o próximo pedido nem espera o prazo
    calls.length = 0;
    out = "";
    await p.stream({ model: "google/gemini-3.8-flash", messages: msgs }, (t) => (out += t));
    expect(calls).toEqual(["anthropic:claude-sonnet-5-5"]);
  });

  it("sem reserva e travado: erro (a tela mostra em vez de ficar pensando)", async () => {
    const p = new RoutedProvider({ direct: { google: hang([]) }, models, timeouts: { firstChunkMs: 30 } });
    await expect(p.stream({ model: "google/gemini-3.8-flash", messages: msgs }, () => {})).rejects.toMatchObject({ status: 504 });
  });

  it("parou no meio por tempo demais: erro, sem trocar (não duplica texto)", async () => {
    const calls: string[] = [];
    const stall: LLMProvider = {
      name: "google",
      async stream(o, onDelta) {
        calls.push("google");
        onDelta("começo");
        return new Promise<never>(() => {});
      },
    };
    const p = new RoutedProvider({
      direct: { google: stall, anthropic: ok("anthropic", calls) },
      models,
      backupModels: ["anthropic/claude-sonnet-5.5"],
      timeouts: { firstChunkMs: 1000, idleMs: 30 },
    });
    await expect(p.stream({ model: "google/gemini-3.8-flash", messages: msgs }, () => {})).rejects.toThrow(/parou de responder/);
    expect(calls).toEqual(["google"]);
  });

  it("terminou sem texto nenhum: tenta o de reserva", async () => {
    const calls: string[] = [];
    const p = new RoutedProvider({
      direct: { google: ok("google", calls, ""), anthropic: ok("anthropic", calls) },
      models,
      backupModels: ["google/gemini-3.8-flash", "anthropic/claude-sonnet-5.5"],
    });
    let out = "";
    const res = await p.stream({ model: "google/gemini-3.8-flash", messages: msgs }, (t) => (out += t));
    expect(out).toBe("oi de anthropic");
    expect(res.servedModel).toBe("anthropic/claude-sonnet-5.5");
  });

  it("modelo de reserva funcionando de primeira: não informa servedModel", async () => {
    const p = new RoutedProvider({ direct: { anthropic: ok("anthropic", []) }, models, backupModels: ["anthropic/claude-sonnet-5.5"] });
    const res = await p.stream({ model: "anthropic/claude-sonnet-5.5", messages: msgs }, () => {});
    expect(res.servedModel).toBeUndefined();
  });

  it("setupProviders já define os de reserva: um de cada fornecedor primeiro", () => {
    const order = backupOrder(DEFAULT_MODELS.filter((m) => !m.providerModel.startsWith("openai/")));
    expect(order.slice(0, 2).map((m) => m.split("/")[0]).sort()).toEqual(["anthropic", "google"]);
  });
});

describe("CHAT_VENDORS: chat só com os fornecedores escolhidos", () => {
  it("anthropic: o catálogo do chat fica só com Claude, as imagens continuam", () => {
    const s = setupProviders({ anthropicKey: "a", geminiKey: "g", chatVendors: ["anthropic"] }, DEFAULT_MODELS, DEFAULT_IMAGE_MODELS);
    expect(s.models.length).toBeGreaterThan(0);
    expect(s.models.every((m) => m.providerModel.startsWith("anthropic/"))).toBe(true);
    expect(s.imageModels.some((m) => m.providerModel.startsWith("google/"))).toBe(true);
    // o nível intermediário cai num Claude
    const tiers = resolveTierDefaults(s.models, TIER_DEFAULT);
    expect(s.models.find((m) => m.id === tiers.balanced)?.providerModel).toMatch(/^anthropic\//);
  });

  it("vazio: todos os fornecedores com chave", () => {
    const s = setupProviders({ anthropicKey: "a", geminiKey: "g", chatVendors: [] }, DEFAULT_MODELS, DEFAULT_IMAGE_MODELS);
    expect(s.models.some((m) => m.providerModel.startsWith("google/"))).toBe(true);
  });
});

describe("OpenAI direto", () => {
  it("converte mensagens para a API Responses", () => {
    const r = toOpenAIResponses(convo);
    expect(r.instructions).toBe("Seja breve.");
    expect(r.input).toEqual([
      { role: "assistant", content: "Oi!" },
      { role: "user", content: [{ type: "input_text", text: "veja" }, { type: "input_image", image_url: "data:image/png;base64,QUJD" }] },
    ]);
    expect([openAIImageSize("1:1"), openAIImageSize("16:9"), openAIImageSize("3:4")]).toEqual(["1024x1024", "1536x1024", "1024x1536"]);
  });

  it("streaming: junta os deltas, lê tokens, não guarda a conversa na OpenAI", async () => {
    failStatus = 0;
    let out = "";
    const r = await new OpenAIProvider("sk-test", base).stream({ model: "gpt-6-luna", messages: convo, maxTokens: 200 }, (t) => (out += t));
    expect(out).toBe("Olá, Douglas");
    expect(r).toEqual({ inputTokens: 90, outputTokens: 6 });
    expect(seen!.headers.authorization).toBe("Bearer sk-test");
    expect(JSON.parse(seen!.body)).toMatchObject({ model: "gpt-6-luna", stream: true, store: false, max_output_tokens: 200, instructions: "Seja breve." });
    expect(JSON.parse(seen!.body).tools).toBeUndefined();
  });

  it("busca na web: declara a ferramenta, conta as buscas, cobra US$ 0,01 cada e devolve as fontes", async () => {
    const r = await new OpenAIProvider("sk-test", base).stream({ model: "gpt-6-luna", messages: convo, webSearch: true }, () => {});
    expect(JSON.parse(seen!.body).tools).toEqual([{ type: "web_search" }]);
    expect(r.webSearches).toBe(1);
    expect(r.webSearchCostUSD).toBe(0.01);
    expect(r.sources).toEqual([{ url: "https://www.bcb.gov.br/x", title: "BCB" }]);
  });

  it("imagem nova (JSON) e ajuste com referência (multipart image[])", async () => {
    const p = new OpenAIProvider("sk-test", base);
    const a = await p.generateImage({ model: "gpt-image-2", prompt: "gato", aspectRatio: "16:9" });
    expect(seen!.url).toBe("/images/generations");
    expect(JSON.parse(seen!.body)).toMatchObject({ model: "gpt-image-2", prompt: "gato", size: "1536x1024", n: 1 });
    expect(a.images[0].mime).toBe("image/png");
    expect(a.costUSD).toBeUndefined(); // a rota usa o estUSD do catálogo
    await p.generateImage({ model: "gpt-image-2", prompt: "fundo azul", aspectRatio: "1:1", references: [`data:image/png;base64,${PNG_B64}`] });
    expect(seen!.url).toBe("/images/edits");
    expect(seen!.contentType).toMatch(/multipart\/form-data/);
    expect(seen!.body).toContain('name="image[]"');
    expect(seen!.body).toContain("fundo azul");
  });

  it("erro HTTP vira ProviderError com status (o roteador troca de caminho)", async () => {
    failStatus = 429;
    await expect(new OpenAIProvider("sk-test", base).stream({ model: "x", messages: convo }, () => {})).rejects.toMatchObject({ status: 429 });
    failStatus = 0;
  });
});

describe("Gemini direto", () => {
  it("converte mensagens (papel model, instrução de sistema à parte, começa pela pessoa)", () => {
    const r = toGemini(convo);
    expect(r.system).toBe("Seja breve.");
    expect(r.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
    expect(r.contents[2].parts).toEqual([{ text: "veja" }, { inline_data: { mime_type: "image/png", data: "QUJD" } }]);
  });

  it("streaming: ignora o raciocínio no texto, mas cobra os tokens dele", async () => {
    failStatus = 0;
    let out = "";
    const r = await new GeminiProvider("AIza-test", base).stream({ model: "gemini-3.8-flash", messages: convo, maxTokens: 300 }, (t) => (out += t));
    expect(out).toBe("Olá, Douglas");
    expect(r).toEqual({ inputTokens: 80, outputTokens: 25 });
    expect(seen!.url).toBe("/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
    expect(seen!.headers["x-goog-api-key"]).toBe("AIza-test");
    expect(JSON.parse(seen!.body)).toMatchObject({ systemInstruction: { parts: [{ text: "Seja breve." }] }, generationConfig: { maxOutputTokens: 300 } });
  });

  it("Busca Google: conta as consultas (US$ 0,014 cada) e devolve as fontes", async () => {
    const r = await new GeminiProvider("AIza-test", base).stream({ model: "gemini-3.8-flash", messages: convo, webSearch: true }, () => {});
    expect(JSON.parse(seen!.body).tools).toEqual([{ google_search: {} }]);
    expect(r.webSearches).toBe(2);
    expect(r.webSearchCostUSD).toBeCloseTo(0.028);
    expect(r.sources).toEqual([{ url: "https://g1.globo.com/a", title: "g1" }]);
  });

  it("imagem: pede só IMAGE no formato escolhido e lê inlineData", async () => {
    const r = await new GeminiProvider("AIza-test", base).generateImage({
      model: "gemini-3.1-flash-image",
      prompt: "hambúrguer",
      aspectRatio: "9:16",
      references: [`data:image/png;base64,${PNG_B64}`],
    });
    expect(seen!.url).toBe("/models/gemini-3.1-flash-image:generateContent");
    const body = JSON.parse(seen!.body);
    expect(body.generationConfig).toEqual({ responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "9:16", imageSize: "1K" } });
    expect(body.contents[0].parts[0].inline_data.mime_type).toBe("image/png");
    expect(body.contents[0].parts.at(-1)).toEqual({ text: "hambúrguer" });
    expect(r.images).toHaveLength(1);
    expect(r.images[0].mime).toBe("image/png");
  });
});
