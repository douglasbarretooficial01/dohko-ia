import vm from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CONFIG } from "../src/credits/config.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider } from "../src/llm/provider.js";
import { toCsv } from "../src/routes/appdata.js";
import { pixPayload } from "../src/sdk/pix.js";
import { injectSdk, sdkSource, sdkTags } from "../src/sdk/source.js";

// estes testes publicam apps sem tratar da cobrança: hospedagem grátis (a paga é testada em skills-downloads.test.ts)
CONFIG.hostingMonthlyBRL = 0;

describe("Pix copia e cola", () => {
  it("bate com o exemplo do manual do Banco Central (CRC incluso)", () => {
    expect(pixPayload({ chave: "123e4567-e12b-12d1-a456-426655440000", nome: "Fulano de Tal", cidade: "BRASILIA" })).toBe(
      "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D",
    );
  });
  it("valor, acentos removidos e limites de tamanho", () => {
    const p = pixPayload({ chave: "a@b.com", nome: "Salão da Conceição Beleza e Estética", cidade: "São José dos Campos", valor: 49.9, txid: "PED-123" });
    expect(p).toContain("540549.90");
    expect(p).toContain("5925Salao da Conceicao Beleza60");
    expect(p).toContain("6015Sao Jose dos Ca");
    expect(p).toContain("0506PED123");
    expect(() => pixPayload({ chave: "", nome: "x", cidade: "y" })).toThrow();
  });
});

describe("SDK dos apps", () => {
  const run = (cfg: object, fetchImpl: (url: string, init: RequestInit) => Promise<unknown>) => {
    const win: Record<string, unknown> = { __DOHKO: cfg, open: () => {} };
    const ctx = vm.createContext({ window: win, fetch: fetchImpl, document: { querySelector: () => null }, encodeURIComponent, JSON, Promise, Object, String, Math, Error });
    vm.runInContext(sdkSource(), ctx);
    return win.dohko as Record<string, (...a: unknown[]) => unknown> & { modo: string };
  };

  it("expõe enviar, pix, qrcode e whatsapp; traduz erros do servidor", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const dohko = run({ api: "https://x/apps/live/loja", mode: "live" }, async (url, init) => {
      calls.push({ url, init });
      if (url.includes("privada")) return { ok: false, json: async () => ({ error: "COLECAO_PRIVADA" }) };
      return { ok: true, json: async () => ({ id: "rec_1", records: [{ id: "r1", data: { hora: "10:00" }, created_at: "2026-11-28" }] }) };
    });
    expect(dohko.modo).toBe("publicado");
    expect(await dohko.enviar("pedidos", { nome: "Ana" })).toEqual(expect.objectContaining({ id: "rec_1" }));
    expect(calls[0].url).toBe("https://x/apps/live/loja/records/pedidos");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ data: { nome: "Ana" } });
    expect(await dohko.listar("publico_horarios")).toEqual([{ hora: "10:00", id: "r1", criadoEm: "2026-11-28" }]);
    await expect(dohko.listar("privada")).rejects.toThrow(/privada/);
    expect(dohko.pix({ chave: "123e4567-e12b-12d1-a456-426655440000", nome: "Fulano de Tal", cidade: "BRASILIA" })).toMatch(/1D3D$/);
    expect(dohko.whatsapp("(11) 99999-0000", "Olá!")).toBe("https://wa.me/5511999990000?text=Ol%C3%A1!");
    const div = { innerHTML: "" };
    dohko.qrcode(div, "teste");
    expect(div.innerHTML).toContain("<svg");
  });

  it("injeção do SDK: logo depois do <head>, sem quebrar com </script> na configuração", () => {
    const tags = sdkTags("/apps/live/x</script>", "live");
    expect(tags).not.toContain("x</script>");
    expect(injectSdk("<html><head><title>a</title></head></html>", "<!--sdk-->")).toBe("<html><head><!--sdk--><title>a</title></head></html>");
    expect(injectSdk("<p>oi</p>", "<!--sdk-->")).toBe("<!--sdk--><p>oi</p>");
  });

  it("CSV para Excel: BOM, ponto e vírgula, aspas e proteção contra fórmula", () => {
    const csv = toCsv([
      { data: { nome: "Ana; Silva", obs: '=HYPERLINK("x")' }, created_at: "2026-11-28T12:00:00Z" },
      { data: { nome: "Bia", telefone: "11999" }, created_at: "2026-11-28T13:00:00Z" },
    ]);
    expect(csv.startsWith("﻿data_hora;nome;obs;telefone\r\n")).toBe(true);
    expect(csv).toContain('"Ana; Silva"');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain(";Bia;;11999");
  });
});

const DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!DB)("dados dos apps", () => {
  const pool = createPool(DB!);
  const app = buildApp({
    pool,
    engine: new CreditEngine(new PostgresRepo(pool)),
    apiKey: "k".repeat(20),
    catalog: new ModelCatalog(),
    provider: new MockProvider(0),
    sessionSecret: "s".repeat(40),
  });
  const cookies: Record<string, string> = {};
  const as = (who: string) => (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) =>
    app.inject({ method, url, headers: { cookie: cookies[who], "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });
  const anon = (method: "GET" | "POST" | "OPTIONS", url: string, body?: unknown, ip = "1.1.1.1") =>
    app.inject({ method, url, remoteAddress: ip, headers: { "content-type": "application/json", origin: "null" }, payload: body ? JSON.stringify(body) : undefined });

  let appId = "";
  let dataApi = "";

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    for (const [who, email] of [["ana", "ana@x.com"], ["bia", "bia@x.com"]]) {
      const r = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: who, email, password: "senha-forte-1" } });
      cookies[who] = String(r.headers["set-cookie"]).split(";")[0];
    }
    appId = (await as("ana")("POST", "/api/conversations", { kind: "build" })).json().id;
    await as("ana")("POST", `/api/conversations/${appId}/messages`, { content: "Formulário de contato do salão" });
    dataApi = (await as("ana")("GET", `/api/conversations/${appId}`)).json().dataApi;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it("SDK é servido como JavaScript e o app de exemplo já usa dohko.enviar", async () => {
    const r = await app.inject({ method: "GET", url: "/sdk.js" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("javascript");
    expect(r.body).toContain("window.dohko");
    expect(dataApi).toMatch(new RegExp(`^/apps/test/${appId}/[0-9a-f]{32}$`));
    const conv = (await as("ana")("GET", `/api/conversations/${appId}`)).json();
    expect(conv.artifactHtml).toContain('dohko.enviar("contatos"');
  });

  it("prévia: qualquer um com o endereço envia; coleção privada não é listada; CORS aberto", async () => {
    const pre = await anon("OPTIONS", `${dataApi}/records/contatos`);
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("*");

    const r = await anon("POST", `${dataApi}/records/contatos`, { data: { nome: "Carla", whatsapp: "11999990000" } });
    expect(r.statusCode).toBe(201);
    expect(r.headers["access-control-allow-origin"]).toBe("*");

    const priv = await anon("GET", `${dataApi}/records/contatos`);
    expect(priv.statusCode).toBe(403);
    expect(priv.json().error).toBe("COLECAO_PRIVADA");
    expect(priv.headers["access-control-allow-origin"]).toBe("*");

    await anon("POST", `${dataApi}/records/publico_horarios`, { data: { dia: "2026-12-01", hora: "10:00" } });
    const pub = await anon("GET", `${dataApi}/records/publico_horarios`);
    expect(pub.json().records).toHaveLength(1);
    expect(pub.json().records[0].data).toEqual({ dia: "2026-12-01", hora: "10:00" });
  });

  it("chave da prévia errada, coleção inválida e dados grandes são recusados", async () => {
    expect((await anon("POST", `/apps/test/${appId}/${"0".repeat(32)}/records/x`, { data: { a: 1 } })).statusCode).toBe(404);
    expect((await anon("POST", `${dataApi}/records/Pedidos!`, { data: { a: 1 } })).statusCode).toBe(400);
    expect((await anon("POST", `${dataApi}/records/x`, { data: { a: "x".repeat(25_000) } })).json().error).toBe("DADOS_GRANDES_DEMAIS");
  });

  it("limite de envios por minuto por pessoa", async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await anon("POST", `${dataApi}/records/spam`, { data: { i } }, "9.9.9.9")).statusCode;
    expect(last).toBe(429);
    expect((await anon("POST", `${dataApi}/records/spam`, { data: { i: 0 } }, "8.8.8.8")).statusCode).toBe(201);
  });

  it("painel do dono: coleções, registros, CSV; outra pessoa não vê", async () => {
    const d = (await as("ana")("GET", `/api/conversations/${appId}/data?env=test&collection=contatos`)).json();
    expect(d.collections.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(["contatos", "publico_horarios", "spam"]));
    expect(d.records[0].data.nome).toBe("Carla");

    const csv = await as("ana")("GET", `/api/conversations/${appId}/data.csv?env=test&collection=contatos`);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body).toContain("Carla");

    expect((await as("bia")("GET", `/api/conversations/${appId}/data`)).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/conversations/${appId}/data` })).statusCode).toBe(401);
    expect((await as("bia")("DELETE", `/api/conversations/${appId}/data/${d.records[0].id}`)).statusCode).toBe(404);
  });

  it("publicado: SDK injetado no /p/:slug, dados separados da prévia; dono apaga um registro", async () => {
    const pub = (await as("ana")("POST", `/api/conversations/${appId}/publish`)).json();
    const page = await app.inject({ method: "GET", url: `/p/${pub.slug}` });
    expect(page.headers["content-security-policy"]).not.toContain("allow-same-origin");
    expect(page.body).toContain(`"api":"/apps/live/${pub.slug}"`);
    expect(page.body).toContain('<script src="/sdk.js"></script>');

    const r = await anon("POST", `/apps/live/${pub.slug}/records/contatos`, { data: { nome: "Cliente real" } }, "2.2.2.2");
    expect(r.statusCode).toBe(201);
    const live = (await as("ana")("GET", `/api/conversations/${appId}/data?env=live`)).json();
    expect(live.records.map((x: { data: { nome: string } }) => x.data.nome)).toEqual(["Cliente real"]);

    // limpar de uma vez só apaga os de teste
    await as("ana")("DELETE", `/api/conversations/${appId}/data`);
    expect((await as("ana")("GET", `/api/conversations/${appId}/data?env=test`)).json().collections).toEqual([]);
    expect((await as("ana")("GET", `/api/conversations/${appId}/data?env=live`)).json().records).toHaveLength(1);

    expect((await as("ana")("DELETE", `/api/conversations/${appId}/data/${live.records[0].id}`)).json().ok).toBe(true);
    expect((await anon("POST", `/apps/live/nao-existe/records/contatos`, { data: { a: 1 } })).statusCode).toBe(404);
  });
});
