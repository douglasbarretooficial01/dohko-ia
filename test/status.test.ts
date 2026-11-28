import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { buildConfigStatus } from "../src/config-status.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider } from "../src/llm/provider.js";

const base = {
  nodeEnv: "development",
  appUrl: "http://localhost:3000",
  providerName: "mock",
  stripeSecretKey: "",
  stripeWebhookSecret: "",
  resendApiKey: "",
  mailFrom: "Dohko <x@y.com>",
  ssoProviders: [] as string[],
  adminEmails: [] as string[],
};

describe("status da configuração", () => {
  it("instalação nova: IA, Stripe e webhook faltando; nenhum valor de chave aparece", () => {
    const s = buildConfigStatus(base);
    const req = s.filter((i) => i.required);
    expect(req.map((i) => i.key)).toEqual(["ai", "stripe", "stripe_webhook"]); // HTTPS só é obrigatório em produção
    expect(req.every((i) => !i.ok)).toBe(true);
    expect(s.find((i) => i.key === "stripe_webhook")!.howTo).toContain("stripe listen");
  });

  it("tudo configurado em produção; nunca expõe as chaves", () => {
    const s = buildConfigStatus({
      ...base,
      nodeEnv: "production",
      appUrl: "https://ia.dohko.com.br",
      providerName: "openrouter",
      stripeSecretKey: "sk_live_SEGREDO123",
      stripeWebhookSecret: "whsec_SEGREDO456",
      resendApiKey: "re_SEGREDO789",
      ssoProviders: ["Google"],
      adminEmails: ["a@b.com"],
    });
    expect(s.every((i) => i.ok)).toBe(true);
    expect(s.find((i) => i.key === "stripe")!.detail).toContain("produção");
    expect(s.find((i) => i.key === "stripe_webhook")!.howTo).toContain("https://ia.dohko.com.br/webhooks/stripe");
    expect(JSON.stringify(s)).not.toMatch(/SEGREDO/);
  });
});

const DB = process.env.TEST_DATABASE_URL;
describe.skipIf(!DB)("GET /api/admin/status", () => {
  const pool = createPool(DB!);
  const app = buildApp({
    pool,
    engine: new CreditEngine(new PostgresRepo(pool)),
    apiKey: "k".repeat(20),
    catalog: new ModelCatalog(),
    provider: new MockProvider(0),
    sessionSecret: "s".repeat(40),
    adminEmails: ["admin@dohko.com"],
    configStatus: () => buildConfigStatus(base),
  });
  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it("só administradores veem; mostra se está pronto para vender", async () => {
    const login = async (email: string) =>
      String((await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "X Y", email, password: "senha-forte-1" } })).headers["set-cookie"]).split(";")[0];
    const user = await login("user@x.com");
    const admin = await login("admin@dohko.com");
    expect((await app.inject({ method: "GET", url: "/api/admin/status", headers: { cookie: user } })).statusCode).toBe(403);
    const r = (await app.inject({ method: "GET", url: "/api/admin/status", headers: { cookie: admin } })).json();
    expect(r.readyToSell).toBe(false);
    expect(r.items.length).toBe(8);
  });
});
