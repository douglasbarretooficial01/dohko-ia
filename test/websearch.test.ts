import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { AnthropicProvider, MockProvider, OpenRouterProvider, type LLMProvider, type StreamOptions } from "../src/llm/provider.js";
import { mergeSources, needsWebSearch, shouldSearch, webSearchNote, WEB_SEARCH } from "../src/llm/websearch.js";

const DB = process.env.TEST_DATABASE_URL;

describe("quando pesquisar na web", () => {
  it("perguntas sobre fatos atuais pesquisam; o resto não", () => {
    for (const q of [
      "qual a cotação do dólar hoje?",
      "quanto custa um iPhone 17 no Brasil?",
      "quem ganhou o jogo do Flamengo ontem?",
      "últimas notícias sobre a reforma tributária",
      "qual a taxa Selic atual?",
      "previsão do tempo em Curitiba amanhã",
      "pesquise na web fornecedores de embalagem em SP",
    ]) {
      expect(needsWebSearch(q), q).toBe(true);
    }
    for (const q of ["oi", "Escreva uma mensagem de cobrança educada para o WhatsApp", "Explique a diferença entre MEI e Simples Nacional", "revise este contrato"]) {
      expect(needsWebSearch(q), q).toBe(false);
    }
  });

  it("modo manual manda; construtor de apps nunca pesquisa", () => {
    expect(shouldSearch("on", "chat", "oi")).toBe(true);
    expect(shouldSearch("off", "chat", "cotação do dólar hoje")).toBe(false);
    expect(shouldSearch("auto", "chat", "cotação do dólar hoje")).toBe(true);
    expect(shouldSearch("on", "build", "cotação do dólar hoje")).toBe(false);
  });

  it("instrução leva a data de Brasília e pede fontes citadas", () => {
    const note = webSearchNote(new Date("2026-12-06T01:00:00Z")); // ainda dia 5 em Brasília
    expect(note).toContain("5 de dezembro de 2026");
    expect(note).toMatch(/Cite as fontes/);
  });

  it("fontes: sem repetir, só http(s), título cai para o domínio, no máximo o limite", () => {
    const out = mergeSources([], [
      { url: "https://www.bcb.gov.br/x", title: "" },
      { url: "https://www.bcb.gov.br/x", title: "Repetida" },
      { url: "javascript:alert(1)", title: "Perigosa" },
      { url: "https://g1.globo.com/a", title: " Notícia " },
    ]);
    expect(out).toEqual([
      { url: "https://www.bcb.gov.br/x", title: "bcb.gov.br" },
      { url: "https://g1.globo.com/a", title: "Notícia" },
    ]);
    const many = mergeSources([], Array.from({ length: 30 }, (_, i) => ({ url: `https://s${i}.com`, title: `S${i}` })));
    expect(many).toHaveLength(WEB_SEARCH.maxSources);
  });
});

describe("busca pelo OpenRouter (plugin web)", () => {
  let srv: Server;
  let base = "";
  let body: any = null;
  let withCost = true;
  beforeAll(async () => {
    srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        body = JSON.parse(raw);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const cite = (url: string, title: string) => ({ type: "url_citation", url_citation: { url, title, start_index: 0, end_index: 5 } });
        const d = (x: object) => `data: ${JSON.stringify(x)}\n\n`;
        res.write(d({ choices: [{ delta: { content: "O dólar fechou a R$ 5,40 " } }] }));
        res.write(d({ choices: [{ delta: { content: "([bcb](https://bcb.gov.br))." , annotations: [cite("https://www.bcb.gov.br/cotacao", "Cotações BCB")] } }] }));
        res.write(d({ choices: [{ delta: {}, message: { annotations: [cite("https://www.bcb.gov.br/cotacao", "Cotações BCB"), cite("https://valor.globo.com/x", "Valor")] } }] }));
        res.write(d({ choices: [{ delta: {} }], usage: { prompt_tokens: 3000, completion_tokens: 40, ...(withCost ? { cost: 0.0081 } : {}) } }));
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => srv.listen(0, r));
    base = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterAll(() => srv.close());

  it("liga o plugin, junta as fontes e confia no custo real (que já inclui a busca)", async () => {
    withCost = true;
    const p = new OpenRouterProvider("sk-or", "http://localhost", base, "parallel");
    const r = await p.stream({ model: "x", messages: [{ role: "user", content: "dólar hoje?" }], webSearch: true }, () => {});
    expect(body.plugins).toEqual([{ id: "web", engine: "parallel", max_results: WEB_SEARCH.maxResults }]);
    expect(r.costUSD).toBe(0.0081);
    expect(r.webSearchCostUSD).toBeUndefined();
    expect(r.webSearches).toBe(1);
    expect(r.sources).toEqual([
      { url: "https://www.bcb.gov.br/cotacao", title: "Cotações BCB" },
      { url: "https://valor.globo.com/x", title: "Valor" },
    ]);
    expect(p.webSearchUSD).toBe(0.005);
  });

  it("sem custo informado, a busca entra pela tabela; sem busca, nada de plugin", async () => {
    withCost = false;
    const p = new OpenRouterProvider("sk-or", "http://localhost", base);
    const r = await p.stream({ model: "x", messages: [{ role: "user", content: "dólar hoje?" }], webSearch: true }, () => {});
    expect(r.webSearchCostUSD).toBe(0.007);
    const r2 = await p.stream({ model: "x", messages: [{ role: "user", content: "oi" }] }, () => {});
    expect(body.plugins).toBeUndefined();
    expect(r2.sources).toBeUndefined();
  });
});

describe("busca pelo Claude direto (ferramenta web_search)", () => {
  let srv: Server;
  let url = "";
  let body: any = null;
  beforeAll(async () => {
    srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        body = JSON.parse(raw);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
        res.write(ev("message_start", { message: { usage: { input_tokens: 2000, output_tokens: 1 } } }));
        res.write(ev("content_block_start", { index: 0, content_block: { type: "server_tool_use", id: "srv_1", name: "web_search", input: {} } }));
        res.write(ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"placar flamengo"}' } }));
        res.write(ev("content_block_start", {
          index: 1,
          content_block: {
            type: "web_search_tool_result",
            tool_use_id: "srv_1",
            content: [
              { type: "web_search_result", url: "https://ge.globo.com/jogo", title: "ge: Flamengo 2 x 1", encrypted_content: "x" },
              { type: "web_search_result", url: "https://www.cbf.com.br/", title: "CBF" },
            ],
          },
        }));
        res.write(ev("content_block_start", { index: 2, content_block: { type: "text", text: "" } }));
        res.write(ev("content_block_delta", { index: 2, delta: { type: "text_delta", text: "O Flamengo venceu por 2 a 1." } }));
        res.write(ev("content_block_delta", { index: 2, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://ge.globo.com/jogo", title: "ge: Flamengo 2 x 1", cited_text: "..." } } }));
        res.write(ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30, server_tool_use: { web_search_requests: 2 } } }));
        res.end(ev("message_stop", {}));
      });
    });
    await new Promise<void>((r) => srv.listen(0, r));
    url = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterAll(() => srv.close());

  it("declara a ferramenta, lê as fontes e cobra US$ 0,01 por busca à parte dos tokens", async () => {
    let out = "";
    const r = await new AnthropicProvider("sk-ant", url).stream(
      { model: "claude-haiku-5-5", messages: [{ role: "user", content: "placar do Flamengo" }], webSearch: true },
      (t) => (out += t),
    );
    expect(body.tools).toEqual([{ type: "web_search_20260318", name: "web_search", max_uses: WEB_SEARCH.maxUses }]);
    expect(out).toBe("O Flamengo venceu por 2 a 1.");
    expect(r).toMatchObject({ inputTokens: 2000, outputTokens: 30, webSearches: 2, webSearchCostUSD: 0.02 });
    expect(r.sources).toEqual([
      { url: "https://ge.globo.com/jogo", title: "ge: Flamengo 2 x 1" },
      { url: "https://www.cbf.com.br/", title: "CBF" },
    ]);
  });

  it("sem busca pedida, não declara ferramenta", async () => {
    await new AnthropicProvider("sk-ant", url).stream({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "oi" }] }, () => {});
    expect(body.tools).toBeUndefined();
  });
});

describe("modo simulado", () => {
  it("devolve fontes de exemplo sem custo", async () => {
    const r = await new MockProvider(0).stream({ model: "x", messages: [{ role: "user", content: "dólar hoje" }], webSearch: true }, () => {});
    expect(r.sources?.length).toBeGreaterThan(0);
    expect(r.webSearchCostUSD).toBe(0);
  });
});

describe.skipIf(!DB)("busca na web no chat (/api)", () => {
  const pool = createPool(DB!);
  const engine = new CreditEngine(new PostgresRepo(pool));
  const catalog = new ModelCatalog();
  const mock = new MockProvider(0);
  let last: StreamOptions | null = null;
  // provedor de teste que cobra a busca à parte, como a Anthropic direto
  const provider: LLMProvider = {
    name: "test",
    webSearchUSD: 0.01,
    async stream(opts, onDelta) {
      last = opts;
      const r = await mock.stream(opts, onDelta);
      return opts.webSearch ? { ...r, webSearches: 1, webSearchCostUSD: 0.01 } : r;
    },
  };
  const app = buildApp({ pool, engine, apiKey: "k".repeat(20), catalog, provider, sessionSecret: "s".repeat(40) });
  let cookie = "";
  let chatId = "";

  const call = (method: "GET" | "POST", url: string, body?: unknown) =>
    app.inject({ method, url, headers: { cookie, "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });
  const sse = (payload: string) =>
    payload
      .split("\n\n")
      .filter(Boolean)
      .map((block) => ({ event: block.match(/^event: (.+)$/m)?.[1], data: JSON.parse(block.match(/^data: (.+)$/m)?.[1] ?? "null") }));
  const systemOf = (o: StreamOptions | null) => String(o?.messages.find((m) => m.role === "system")?.content ?? "");

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    const r = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Ana", email: "ana-web@teste.com", password: "senha-forte-123" } });
    cookie = String(r.headers["set-cookie"]).split(";")[0];
    chatId = (await call("POST", "/api/conversations", { kind: "chat" })).json().id;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it("estimativa avisa que vai pesquisar e já conta o custo da busca", async () => {
    const q = "qual a cotação do dólar hoje?";
    const auto = (await call("POST", "/api/estimate", { conversationId: chatId, content: q, model: "claude-haiku" })).json();
    const off = (await call("POST", "/api/estimate", { conversationId: chatId, content: q, model: "claude-haiku", webSearch: "off" })).json();
    expect(auto.webSearch).toBe(true);
    expect(off.webSearch).toBe(false);
    expect(auto.expected).toBeGreaterThan(off.expected);
  });

  it("pergunta atual: pesquisa, cita as fontes, guarda na mensagem e cobra a busca", async () => {
    const r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "qual a cotação do dólar hoje?", model: "auto" });
    const events = sse(r.payload);
    expect(events[0].data.webSearch).toBe(true);
    expect(last!.webSearch).toBe(true);
    expect(systemOf(last)).toContain("busca na web");
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.sources.length).toBeGreaterThan(0);

    const conv = (await call("GET", `/api/conversations/${chatId}`)).json();
    expect(conv.messages.at(-1).sources).toEqual(done.data.sources);
    const usage = await pool.query("select task_type, tool_cost_usd, real_cost_brl, credits from action_usage order by created_at desc limit 1");
    expect(usage.rows[0].task_type).toMatch(/:web$/);
    expect(Number(usage.rows[0].tool_cost_usd)).toBeCloseTo(0.01);
    expect(Number(usage.rows[0].real_cost_brl)).toBeGreaterThanOrEqual(0.01 * 5.5); // a busca entra no custo real (margem)
    expect(Number(done.data.credits)).toBe(Number(usage.rows[0].credits));
  });

  it("pergunta comum não pesquisa; 'on' força; 'off' desliga", async () => {
    let r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "Escreva uma saudação curta", model: "auto" });
    expect(sse(r.payload)[0].data.webSearch).toBe(false);
    expect(last!.webSearch).toBe(false);
    expect(systemOf(last)).not.toContain("busca na web");
    expect(sse(r.payload).at(-1)!.data.sources).toBeNull();

    r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "Escreva uma saudação curta", model: "auto", webSearch: "on" });
    expect(last!.webSearch).toBe(true);

    r = await call("POST", `/api/conversations/${chatId}/messages`, { content: "notícias de hoje", model: "auto", webSearch: "off" });
    expect(last!.webSearch).toBe(false);
  });

  it("construtor de apps nunca pesquisa, mesmo com 'on'", async () => {
    const appId = (await call("POST", "/api/conversations", { kind: "build" })).json().id;
    await call("POST", `/api/conversations/${appId}/messages`, { content: "app com a cotação do dólar hoje", model: "auto", webSearch: "on" });
    expect(last!.webSearch).toBe(false);
  });

  it("modo inválido → 400", async () => {
    expect((await call("POST", `/api/conversations/${chatId}/messages`, { content: "x", webSearch: "talvez" })).statusCode).toBe(400);
  });
});
