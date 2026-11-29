import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OpenRouterProvider, ProviderError } from "../src/llm/provider.js";

// Servidor falso que imita o streaming do OpenRouter (formato OpenAI + comentários + usage com custo)
let server: Server;
let base = "";
let lastBody: any = null;
let mode: "ok" | "error" | "midstream-error" = "ok";

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      lastBody = JSON.parse(body);
      if (mode === "error") {
        res.writeHead(402, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Insufficient credits" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunks = [
        ": OPENROUTER PROCESSING\n\n",
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Olá" } }] })}\n\n`,
        // chunk partido no meio da linha
        `data: ${JSON.stringify({ choices: [{ delta: { content: ", Douglas" } }] })}`.slice(0, 20),
        `data: ${JSON.stringify({ choices: [{ delta: { content: ", Douglas" } }] })}\n\n`.slice(20),
        mode === "midstream-error" ? `data: ${JSON.stringify({ error: { message: "upstream caiu" } })}\n\n` : "",
        `data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 120, completion_tokens: 8, cost: 0.00042 } })}\n\n`,
        "data: [DONE]\n\n",
      ];
      let i = 0;
      const tick = () => (i < chunks.length ? (res.write(chunks[i++]), setTimeout(tick, 5)) : res.end());
      tick();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server.close());

describe("OpenRouterProvider", () => {
  const p = () => new OpenRouterProvider("sk-or-test", "http://localhost", base);

  it("lê o streaming, junta deltas (mesmo partidos) e devolve tokens e custo real", async () => {
    mode = "ok";
    let out = "";
    const r = await p().stream({ model: "anthropic/claude-sonnet-4.5", messages: [{ role: "user", content: "oi" }], maxTokens: 100 }, (t) => (out += t));
    expect(out).toBe("Olá, Douglas");
    expect(r).toEqual({ inputTokens: 120, outputTokens: 8, costUSD: 0.00042 });
    expect(lastBody).toMatchObject({ model: "anthropic/claude-sonnet-4.5", stream: true, usage: { include: true }, max_tokens: 100 });
  });

  it("privacidade reforçada manda o bloco provider (sem coleta e retenção zero); sem ela, não manda", async () => {
    mode = "ok";
    await p().stream({ model: "x", messages: [{ role: "user", content: "oi" }], privacy: true }, () => {});
    expect(lastBody.provider).toEqual({ data_collection: "deny", zdr: true });
    await p().stream({ model: "x", messages: [{ role: "user", content: "oi" }] }, () => {});
    expect(lastBody.provider).toBeUndefined();
  });

  it("erro HTTP vira ProviderError com status", async () => {
    mode = "error";
    await expect(p().stream({ model: "x", messages: [] }, () => {})).rejects.toMatchObject({ status: 402 });
  });

  it("erro no meio do stream vira ProviderError", async () => {
    mode = "midstream-error";
    await expect(p().stream({ model: "x", messages: [] }, () => {})).rejects.toBeInstanceOf(ProviderError);
  });
});

// ---------------------------------------------------------------------------
// Anthropic direto
// ---------------------------------------------------------------------------
import { AnthropicProvider, toAnthropic } from "../src/llm/provider.js";

describe("AnthropicProvider", () => {
  let srv: Server;
  let url = "";
  let seen: { headers: Record<string, unknown>; body: any } | null = null;
  let fail = false;
  beforeAll(async () => {
    srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen = { headers: req.headers, body: JSON.parse(body) };
        if (fail) {
          res.writeHead(401, { "content-type": "application/json" });
          return res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
        const chunks = [
          ev("message_start", { message: { usage: { input_tokens: 40, cache_read_input_tokens: 10, output_tokens: 1 } } }),
          ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
          ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Olá" } }),
          ev("ping", {}),
          ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: ", Douglas" } }).slice(0, 30),
          ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: ", Douglas" } }).slice(30),
          ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } }),
          ev("message_stop", {}),
        ];
        let i = 0;
        const tick = () => (i < chunks.length ? (res.write(chunks[i++]), setTimeout(tick, 3)) : res.end());
        tick();
      });
    });
    await new Promise<void>((r) => srv.listen(0, r));
    url = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterAll(() => srv.close());

  it("streaming: junta os deltas (mesmo partidos), soma tokens com cache e manda os cabeçalhos certos", async () => {
    fail = false;
    let out = "";
    const r = await new AnthropicProvider("sk-ant-test", url).stream(
      { model: "claude-sonnet-5-5", messages: [{ role: "system", content: "Seja breve." }, { role: "user", content: "oi" }], maxTokens: 300 },
      (t) => (out += t),
    );
    expect(out).toBe("Olá, Douglas");
    expect(r).toEqual({ inputTokens: 50, outputTokens: 7 });
    expect(seen!.headers["x-api-key"]).toBe("sk-ant-test");
    expect(seen!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen!.body).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 300, system: "Seja breve.", stream: true });
    expect(seen!.body.messages).toEqual([{ role: "user", content: [{ type: "text", text: "oi" }] }]);
  });

  it("chave recusada vira ProviderError com o status (nada é cobrado: o chat libera a reserva)", async () => {
    fail = true;
    await expect(new AnthropicProvider("ruim", url).stream({ model: "x", messages: [{ role: "user", content: "oi" }] }, () => {})).rejects.toMatchObject({
      status: 401,
    });
  });

  it("converte imagens e garante alternância de papéis", () => {
    const r = toAnthropic([
      { role: "system", content: "A" },
      { role: "assistant", content: "Olá!" },
      { role: "user", content: [{ type: "text", text: "veja" }, { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] },
      { role: "user", content: "e então?" },
    ]);
    expect(r.system).toBe("A");
    expect(r.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(r.messages[2].content).toEqual([
      { type: "text", text: "veja" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } },
      { type: "text", text: "e então?" },
    ]);
  });
});
