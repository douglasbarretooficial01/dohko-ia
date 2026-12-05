import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ImageCatalog, looksLikeImageEdit, mockImagePng, mockSize, shouldGenerateImage, wantsImage, DEFAULT_IMAGE_MODELS } from "../src/llm/images.js";
import { ModelCatalog } from "../src/llm/models.js";
import { decodeImage, MockProvider, OpenRouterProvider, type ImageOptions, type LLMProvider } from "../src/llm/provider.js";
import { FORBIDDEN_BRANDS } from "../src/llm/branding.js";

const DB = process.env.TEST_DATABASE_URL;
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("quando gerar imagem", () => {
  it("pedidos de imagem geram; o resto não", () => {
    for (const q of [
      "crie uma imagem de um hambúrguer artesanal",
      "Gere uma foto de produto para meu perfume",
      "faça um logo para minha padaria",
      "desenhe um mascote para a loja",
      "me dê um banner para a Black Friday",
      "Uma imagem de um gato astronauta",
      "foto de um café na mesa de madeira",
    ]) {
      expect(wantsImage(q), q).toBe(true);
    }
    for (const q of [
      "oi",
      "descreva esta imagem",
      "crie uma legenda para a foto do meu produto",
      "escreva um texto para o Instagram",
      "crie um plano de marketing",
      "o que tem nessa foto?",
    ]) {
      expect(wantsImage(q), q).toBe(false);
    }
  });

  it("ajuste depois de uma imagem também gera; modo manual manda; construtor nunca", () => {
    expect(looksLikeImageEdit("agora deixe o fundo azul")).toBe(true);
    expect(shouldGenerateImage("auto", "chat", "agora deixe o fundo azul", true)).toBe(true);
    expect(shouldGenerateImage("auto", "chat", "agora deixe o fundo azul", false)).toBe(false);
    expect(shouldGenerateImage("on", "chat", "um gato")).toBe(true);
    expect(shouldGenerateImage("off", "chat", "crie uma imagem de um gato")).toBe(false);
    expect(shouldGenerateImage("on", "build", "crie uma imagem de um gato")).toBe(false);
  });

  it("catálogo: padrão existe e não expõe o ID do provedor", () => {
    const c = new ImageCatalog();
    expect(c.default.id).toBe("gpt-image");
    expect(c.list().every((m) => !("providerModel" in m))).toBe(true);
    expect(new ImageCatalog(DEFAULT_IMAGE_MODELS, "nao-existe").default.id).toBe(DEFAULT_IMAGE_MODELS[0].id);
  });

  it("PNG do modo simulado é válido e respeita o formato", () => {
    const png = mockImagePng("16:9");
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(512);
    expect(png.readUInt32BE(20)).toBe(288);
    expect(mockSize("9:16")).toEqual([288, 512]);
  });

  it("recusa SVG e formatos estranhos vindos do provedor", () => {
    expect(decodeImage(PNG_1PX, "image/png")?.mime).toBe("image/png");
    expect(decodeImage(PNG_1PX, undefined)?.mime).toBe("image/png"); // descobre pelos bytes
    expect(decodeImage(`data:image/png;base64,${PNG_1PX}`, undefined)?.mime).toBe("image/png");
    expect(decodeImage(Buffer.from("<svg onload=alert(1)>").toString("base64"), "image/svg+xml")).toBeNull();
    expect(decodeImage("", "image/png")).toBeNull();
  });
});

describe("imagens pelo OpenRouter (API de imagens)", () => {
  let srv: Server;
  let base = "";
  let body: any = null;
  let path = "";
  let fail = false;
  beforeAll(async () => {
    srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        body = JSON.parse(raw);
        path = req.url ?? "";
        if (fail) {
          res.writeHead(400, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: { message: "conteúdo recusado" } }));
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ created: 1, data: [{ b64_json: PNG_1PX, media_type: "image/png" }], usage: { cost: 0.0123 } }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, r));
    base = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterAll(() => srv.close());

  it("chama /images com a mesma chave, pede base64 e lê o custo real", async () => {
    fail = false;
    const p = new OpenRouterProvider("sk-or", "http://localhost", base);
    const r = await p.generateImage({ model: "openai/gpt-image-2", prompt: "um gato", aspectRatio: "16:9", references: ["data:image/png;base64,AAA"], privacy: true });
    expect(path).toBe("/images");
    expect(body).toMatchObject({ model: "openai/gpt-image-2", prompt: "um gato", n: 1, aspect_ratio: "16:9", resolution: "1K", response_format: "b64_json" });
    expect(body.input_references).toEqual([{ type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }]);
    expect(body.provider).toEqual({ data_collection: "deny", zdr: true });
    expect(r.costUSD).toBe(0.0123);
    expect(r.images[0].mime).toBe("image/png");
  });

  it("erro do provedor vira exceção (a rota libera os créditos)", async () => {
    fail = true;
    await expect(new OpenRouterProvider("sk-or", "http://localhost", base).generateImage({ model: "x", prompt: "y", aspectRatio: "1:1" })).rejects.toThrow(/400/);
  });
});

describe.skipIf(!DB)("imagens no chat (/api)", () => {
  const pool = createPool(DB!);
  const engine = new CreditEngine(new PostgresRepo(pool));
  const catalog = new ModelCatalog();
  const mock = new MockProvider(0);
  let last: ImageOptions | null = null;
  let imageCost: number | undefined = 0.02;
  let imageFails = false;
  let chatCalls = 0;
  const provider: LLMProvider = {
    name: "test",
    stream: (o, d) => {
      chatCalls++;
      return mock.stream(o, d);
    },
    async generateImage(opts) {
      last = opts;
      if (imageFails) throw new Error("recusado");
      return { images: [{ data: Buffer.from(PNG_1PX, "base64"), mime: "image/png" }], costUSD: imageCost };
    },
  };
  // como a Anthropic direto: conversa, mas não gera imagens
  const noImages: LLMProvider = { name: "anthropic", stream: (o, d) => mock.stream(o, d) };
  const app = buildApp({ pool, engine, apiKey: "k".repeat(20), catalog, provider, sessionSecret: "s".repeat(40) });
  const appNoImg = buildApp({ pool, engine, apiKey: "k".repeat(20), catalog, provider: noImages, sessionSecret: "s".repeat(40) });
  let cookie = "";
  let chatId = "";

  const call = (method: "GET" | "POST", url: string, body?: unknown, a = app) =>
    a.inject({ method, url, headers: { cookie, "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });
  const sse = (payload: string) =>
    payload
      .split("\n\n")
      .filter(Boolean)
      .map((block) => ({ event: block.match(/^event: (.+)$/m)?.[1], data: JSON.parse(block.match(/^data: (.+)$/m)?.[1] ?? "null") }));
  const lastUsage = async () => (await pool.query("select task_type, mode, tool_cost_usd, real_cost_brl, credits from action_usage order by created_at desc limit 1")).rows[0];

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    const r = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Ana", email: "ana-img@teste.com", password: "senha-forte-123" } });
    cookie = String(r.headers["set-cookie"]).split(";")[0];
    chatId = (await call("POST", "/api/conversations", { kind: "chat" })).json().id;
  });
  afterAll(async () => {
    await app.close();
    await appNoImg.close();
    await pool.end();
  });

  it("/api/models lista os modelos de imagem; sem chave que gere imagens fica indisponível", async () => {
    const m = (await call("GET", "/api/models")).json();
    expect(m.images.available).toBe(true);
    expect(m.images.defaultModel).toBe("gpt-image");
    expect(m.images.models.length).toBeGreaterThanOrEqual(4);
    expect(m.images.models[0].providerModel).toBeUndefined();
    expect((await call("GET", "/api/models", undefined, appNoImg)).json().images.available).toBe(false);
  });

  it("estimativa percebe o pedido de imagem e mostra o custo do modelo escolhido", async () => {
    const q = "crie uma imagem de um hambúrguer artesanal";
    const auto = (await call("POST", "/api/estimate", { conversationId: chatId, content: q })).json();
    expect(auto.image).toMatchObject({ aspectRatio: "1:1", edit: false, available: true });
    expect(auto.model.label).toBe("Dohko Imagem Texto");
    const pro = (await call("POST", "/api/estimate", { conversationId: chatId, content: q, imageModel: "nano-banana-pro" })).json();
    expect(pro.expected).toBeGreaterThan(auto.expected);
    const off = (await call("POST", "/api/estimate", { conversationId: chatId, content: q, image: "off" })).json();
    expect(off.image).toBeNull();
  });

  it("gera, guarda a imagem na conversa e cobra o custo real com margem", async () => {
    const before = (await call("GET", "/api/me")).json().balance.total;
    const r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "crie uma imagem de um hambúrguer artesanal", aspectRatio: "9:16" });
    const events = sse(r.payload);
    expect(events[0].data.image).toEqual({ aspectRatio: "9:16", edit: false });
    expect(last!.model).toBe("openai/gpt-image-2");
    expect(last!.aspectRatio).toBe("9:16");
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.attachments).toHaveLength(1);
    expect(done.data.credits).toBeGreaterThan(0);

    const u = await lastUsage();
    expect(u.task_type).toBe("image:gpt-image");
    expect(Number(u.tool_cost_usd)).toBeCloseTo(0.02);
    expect(Number(u.real_cost_brl)).toBeCloseTo(0.02 * 5.5);
    expect(Number(u.credits)).toBe(done.data.credits);
    const after = (await call("GET", "/api/me")).json().balance.total;
    expect(before - after).toBeCloseTo(done.data.credits, 2);

    const img = await call("GET", `/api/attachments/${done.data.attachments[0].id}`);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.headers["x-content-type-options"]).toBe("nosniff");
    const conv = (await call("GET", `/api/conversations/${chatId}`)).json();
    expect(conv.messages.at(-1).attachments[0].id).toBe(done.data.attachments[0].id);
  });

  it("'agora deixe…' ajusta a imagem anterior (vai como referência), sem passar pelo modelo de texto", async () => {
    const calls = chatCalls;
    const r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "agora deixe o fundo branco" });
    expect(sse(r.payload)[0].data.image.edit).toBe(true);
    expect(last!.references).toHaveLength(1);
    expect(last!.references![0]).toMatch(/^data:image\/png;base64,/);
    expect(chatCalls).toBe(calls);
  });

  it("depois de uma imagem, pergunta comum volta a ser texto", async () => {
    const calls = chatCalls;
    const r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "Quanto devo cobrar por um hambúrguer artesanal?" });
    expect(sse(r.payload)[0].data.image).toBeUndefined();
    expect(chatCalls).toBe(calls + 1);
  });

  it("falha na geração não cobra nada", async () => {
    imageFails = true;
    const before = (await call("GET", "/api/me")).json().balance.total;
    const r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "um cachorro de óculos", image: "on" });
    imageFails = false;
    const ev = sse(r.payload).at(-1)!;
    expect(ev.event).toBe("error");
    expect(ev.data.error).toBe("FALHA_NA_IMAGEM");
    expect((await call("GET", "/api/me")).json().balance.total).toBeCloseTo(before, 2);
  });

  it("sem custo informado, cobra pela tabela do modelo", async () => {
    imageCost = undefined;
    await call("POST", `/api/conversations/${chatId}/messages`, { content: "um logo para a padaria", image: "on", imageModel: "flux-pro" });
    imageCost = 0.02;
    const u = await lastUsage();
    expect(u.task_type).toBe("image:flux-pro");
    expect(Number(u.tool_cost_usd)).toBeCloseTo(0.03);
  });

  it("sem chave que gere imagens: avisa sem citar nenhum fornecedor e não cobra", async () => {
    const before = (await call("GET", "/api/me")).json().balance.total;
    const r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "crie uma imagem de um bolo" }, appNoImg);
    const done = sse(r.payload).at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.content).toMatch(/Dohko IA Online/);
    expect(done.data.content).not.toMatch(/OpenRouter|OpenAI|Gemini|Google|Claude|Anthropic|GPT/i); // o cliente só vê a Dohko
    expect(done.data.content).not.toMatch(FORBIDDEN_BRANDS);
    expect(done.data.credits).toBe(0);
    expect((await call("GET", "/api/me")).json().balance.total).toBeCloseTo(before, 2);
  });

  it("construtor de apps nunca gera imagem; modelo inválido → 400", async () => {
    const appId = (await call("POST", "/api/conversations", { kind: "build" })).json().id;
    const n = last;
    await call("POST", `/api/conversations/${appId}/messages`, { content: "crie uma imagem de um bolo", image: "on" });
    expect(last).toBe(n);
    expect((await call("POST", `/api/conversations/${chatId}/messages`, { content: "crie uma imagem de um bolo", imageModel: "nao-existe" })).statusCode).toBe(400);
    expect((await call("POST", `/api/conversations/${chatId}/messages`, { content: "x", aspectRatio: "2:1" })).statusCode).toBe(400);
  });
});
