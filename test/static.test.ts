import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CreditEngine } from "../src/credits/engine.js";
import { InMemoryRepo } from "../src/credits/repo.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider } from "../src/llm/provider.js";

// Front estático (Dohko UI): arquivos com hash ficam no cache do navegador; o index.html nunca.
describe("front estático", () => {
  const web = mkdtempSync(join(tmpdir(), "dohko-web-"));
  mkdirSync(join(web, "assets"));
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Dohko IA</title>");
  writeFileSync(join(web, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(join(web, "sw.js"), "self.addEventListener('fetch', () => {})");
  writeFileSync(join(web, "manifest.webmanifest"), JSON.stringify({ name: "Dohko IA" }));
  const app = buildApp({
    pool: { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool, // o front estático não toca no banco
    engine: new CreditEngine(new InMemoryRepo()),
    apiKey: "k".repeat(20),
    catalog: new ModelCatalog(),
    provider: new MockProvider(0),
    sessionSecret: "s".repeat(40),
    webDir: web,
  });
  afterAll(() => app.close());

  it("arquivos com hash: cache de 1 ano, imutável", async () => {
    const r = await app.inject({ method: "GET", url: "/assets/index-abc123.js" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("index.html e rotas do app (/c/:id, /painel) sempre conferidos", async () => {
    for (const url of ["/", "/c/abc", "/painel"]) {
      const r = await app.inject({ method: "GET", url });
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain("Dohko IA");
      expect(r.headers["cache-control"]).toBe("no-cache");
    }
  });

  it("app instalável: service worker e manifest sempre conferidos, com os cabeçalhos certos", async () => {
    const sw = await app.inject({ method: "GET", url: "/sw.js" });
    expect(sw.statusCode).toBe(200);
    expect(sw.headers["cache-control"]).toBe("no-cache");
    expect(sw.headers["service-worker-allowed"]).toBe("/");
    const mf = await app.inject({ method: "GET", url: "/manifest.webmanifest" });
    expect(mf.statusCode).toBe(200);
    expect(mf.headers["cache-control"]).toBe("no-cache");
    expect(mf.headers["content-type"]).toContain("application/manifest+json");
  });
});
