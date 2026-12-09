import Fastify, { type FastifyError } from "fastify";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import type Stripe from "stripe";
import { z, ZodError } from "zod";
import { PLANS, TASK_PROFILES } from "./credits/config.js";
import { CreditEngine, InsufficientCreditsError } from "./credits/engine.js";
import { WorkspaceNotFoundError } from "./credits/pg-repo.js";
import { creditsFor, estimate, realCostBRL } from "./credits/pricing.js";
import { createPlanCheckout, createTopupCheckout, handleStripeEvent, type BillingDeps } from "./billing/stripe.js";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import { MAX_FILE_BYTES } from "./uploads.js";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import type { ModelCatalog } from "./llm/models.js";
import type { LLMProvider } from "./llm/provider.js";
import type { ImageCatalog } from "./llm/images.js";
import { userRoutes } from "./routes/user.js";
import { integrationRoutes } from "./routes/integrations.js";
import { appDataPublicRoutes } from "./routes/appdata.js";
import { injectSdk, sdkTags } from "./sdk/source.js";
import { hostingActive } from "./hosting.js";
import type { Mailer } from "./mail.js";
import type { SsoProviderConfig } from "./routes/sso.js";
import type { StatusItem } from "./config-status.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface AppDeps {
  pool: pg.Pool;
  engine: CreditEngine;
  apiKey: string;
  stripe?: Stripe;
  stripeWebhookSecret?: string;
  stripePrices?: Record<string, string>;
  appUrl?: string;
  logger?: boolean;
  catalog: ModelCatalog;
  provider: LLMProvider;
  sessionSecret: string;
  secureCookies?: boolean;
  /** Pasta do front compilado (web/dist). Se existir, é servida em "/". */
  webDir?: string;
  adminEmails?: string[];
  mailer?: Mailer;
  ssoProviders?: SsoProviderConfig[];
  configStatus?: () => StatusItem[];
  /** Modelos de geração de imagem no chat (padrão: DEFAULT_IMAGE_MODELS). */
  imageCatalog?: ImageCatalog;
  /** fetch usado para falar com o GitHub (os testes trocam por um falso). */
  githubFetch?: typeof fetch;
}

/** Rotas internas (agentes/serviços da Dohko) — exigem x-api-key. */
const INTERNAL = ["/workspaces", "/actions", "/plans", "/billing/"];

const Mode = z.enum(["chat", "plan", "build"]);
const Call = z.object({
  model: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
});
const Profile = z.object({
  model: z.string(),
  avgInputTokens: z.number().int().nonnegative(),
  avgOutputTokens: z.number().int().nonnegative(),
  avgToolCostsUSD: z.number().nonnegative().optional(),
});

function profileFor(taskType?: string, profile?: z.infer<typeof Profile>) {
  if (profile) return profile;
  const p = taskType ? TASK_PROFILES[taskType] : undefined;
  if (!p) throw Object.assign(new Error("TIPO_DE_TAREFA_DESCONHECIDO: envie taskType conhecido ou profile"), { statusCode: 400 });
  return p;
}

export function buildApp(d: AppDeps) {
  const app = Fastify({ logger: d.logger ?? false });

  // Guarda o corpo bruto (assinatura do webhook do Stripe precisa dele)
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    req.rawBody = body as Buffer;
    if (!(body as Buffer).length) return done(null, {});
    try {
      done(null, JSON.parse((body as Buffer).toString("utf8")));
    } catch (e) {
      done(Object.assign(e as Error, { statusCode: 400 }), undefined);
    }
  });

  app.register(cookie);

  // Autenticação por chave nas rotas internas. As rotas /api usam sessão (cookie).
  const key = Buffer.from(d.apiKey);
  app.addHook("onRequest", async (req, reply) => {
    if (!INTERNAL.some((p) => req.url.startsWith(p))) return;
    const got = Buffer.from(String(req.headers["x-api-key"] ?? ""));
    if (got.length !== key.length || !timingSafeEqual(got, key)) return reply.code(401).send({ error: "NAO_AUTORIZADO" });
  });

  app.setErrorHandler((err: FastifyError | Error, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "ENTRADA_INVALIDA", details: err.issues });
    if (err instanceof InsufficientCreditsError)
      return reply.code(402).send({ error: "SALDO_INSUFICIENTE", needed: err.needed, available: err.available });
    if (err instanceof WorkspaceNotFoundError) return reply.code(404).send({ error: "WORKSPACE_NAO_ENCONTRADO" });
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: status === 500 ? "ERRO_INTERNO" : err.message });
  });

  app.get("/health", async () => {
    await d.pool.query("select 1");
    return { ok: true };
  });

  // ---------- Workspaces ----------

  app.post("/workspaces", async (req, reply) => {
    const b = z.object({ id: z.string().min(1).optional(), name: z.string().min(1) }).parse(req.body);
    const id = b.id ?? `ws_${randomUUID()}`;
    await d.pool.query("insert into workspaces (id, name) values ($1, $2)", [id, b.name]);
    await d.engine.grantDaily(id);
    return reply.code(201).send({ id, name: b.name, planId: "free" });
  });

  app.get("/workspaces/:id/balance", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await d.engine.grantDaily(id); // concede o diário no 1º acesso do dia (idempotente)
    const r = await d.pool.query("select plan_id from workspaces where id = $1", [id]);
    return { planId: r.rows[0]?.plan_id, ...(await d.engine.balance(id)) };
  });

  app.get("/workspaces/:id/ledger", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(50) }).parse(req.query);
    const r = await d.pool.query(
      `select id, bucket_id, type, amount, action_id, meta, created_at from credit_ledger
       where workspace_id = $1 order by created_at desc limit $2`,
      [id, limit],
    );
    return r.rows;
  });

  app.get("/plans", async () => Object.values(PLANS));

  // ---------- Ações: estimate → reserve → (agente roda) → settle | release ----------

  app.post("/actions/estimate", async (req) => {
    const b = z.object({ mode: Mode, taskType: z.string().optional(), profile: Profile.optional() }).parse(req.body);
    return estimate(b.mode, profileFor(b.taskType, b.profile));
  });

  app.post("/actions/reserve", async (req) => {
    const b = z
      .object({
        workspaceId: z.string(),
        actionId: z.string().min(1),
        mode: Mode,
        amount: z.number().positive().optional(),
        taskType: z.string().optional(),
        profile: Profile.optional(),
      })
      .parse(req.body);
    await d.engine.grantDaily(b.workspaceId);
    const amount = b.amount ?? estimate(b.mode, profileFor(b.taskType, b.profile)).reserve;
    const hold = await d.engine.reserve(b.workspaceId, b.actionId, b.mode, amount);
    return { actionId: hold.actionId, reserved: hold.total };
  });

  app.post("/actions/settle", async (req) => {
    const b = z
      .object({
        workspaceId: z.string(),
        actionId: z.string().min(1),
        mode: Mode,
        taskType: z.string().optional(),
        calls: z.array(Call),
        toolCostsUSD: z.number().nonnegative().optional(),
        completedFraction: z.number().min(0).max(1).optional(),
      })
      .parse(req.body);
    const ev = { mode: b.mode, calls: b.calls, toolCostsUSD: b.toolCostsUSD, completedFraction: b.completedFraction };
    const res = await d.engine.settle(b.workspaceId, b.actionId, ev);
    if (!res.duplicate) {
      const tokens = b.calls.reduce(
        (s, c) => ({ i: s.i + c.inputTokens, o: s.o + c.outputTokens, c: s.c + (c.cachedInputTokens ?? 0) }),
        { i: 0, o: 0, c: 0 },
      );
      await d.pool.query(
        `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, cached_tokens,
           tool_cost_usd, real_cost_brl, credits, writeoff)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (action_id) do nothing`,
        [b.actionId, b.workspaceId, b.mode, b.taskType ?? null, tokens.i, tokens.o, tokens.c, b.toolCostsUSD ?? 0, realCostBRL(ev), creditsFor(ev), res.writeoff],
      );
    }
    return res;
  });

  app.post("/actions/release", async (req) => {
    const b = z.object({ workspaceId: z.string(), actionId: z.string() }).parse(req.body);
    await d.engine.release(b.workspaceId, b.actionId);
    return { released: true };
  });

  // ---------- Cobrança (Stripe) ----------

  const billing = (): BillingDeps => {
    if (!d.stripe) throw Object.assign(new Error("STRIPE_NAO_CONFIGURADO"), { statusCode: 503 });
    return { stripe: d.stripe, pool: d.pool, engine: d.engine, prices: d.stripePrices ?? {}, appUrl: d.appUrl ?? "" };
  };

  // ---------- Integração com outros apps da Dohko (x-api-key) ----------

  app.register(async (scope) => integrationRoutes(scope, { pool: d.pool, engine: d.engine, catalog: d.catalog, provider: d.provider }));

  // ---------- App do usuário (/api) ----------

  app.register(async (scope) => {
    await scope.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
    await userRoutes(scope, {
      pool: d.pool,
      engine: d.engine,
      catalog: d.catalog,
      provider: d.provider,
      sessionSecret: d.sessionSecret,
      secureCookies: d.secureCookies ?? false,
      billing,
      adminEmails: d.adminEmails,
      mailer: d.mailer,
      appUrl: d.appUrl,
      ssoProviders: d.ssoProviders,
      configStatus: d.configStatus,
      imageCatalog: d.imageCatalog,
      githubFetch: d.githubFetch,
    });
  });

  // ---------- Apps publicados (públicos) ----------
  // Servidos com CSP "sandbox": o app roda numa origem isolada, sem acesso à sessão
  // nem às rotas /api de quem estiver logado na Dohko.

  app.register(async (scope) => appDataPublicRoutes(scope, { pool: d.pool, sessionSecret: d.sessionSecret }));

  app.get("/p/:slug", async (req, reply) => {
    const { slug } = z.object({ slug: z.string().max(80) }).parse(req.params);
    const r = await d.pool.query("select published_html, hosting_paid_until from conversations where published_slug = $1", [slug]);
    reply
      .header("content-security-policy", "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads")
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer")
      .type("text/html; charset=utf-8");
    if (!r.rowCount || !r.rows[0].published_html) {
      return reply
        .code(404)
        .send(`<!DOCTYPE html><meta charset="utf-8"><title>App não encontrado</title><body style="font-family:'Open Sans',system-ui,sans-serif;background:#F3F3F6;color:#191C1E;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1>App não encontrado</h1><p>Este link não existe ou foi despublicado.</p><a style="color:#256489" href="/">Criar o seu com a Dohko IA</a></div>`);
    }
    if (!hostingActive(r.rows[0])) {
      return reply
        .code(402)
        .header("cache-control", "no-store")
        .send(`<!DOCTYPE html><meta charset="utf-8"><title>App fora do ar</title><body style="font-family:'Open Sans',system-ui,sans-serif;background:#F3F3F6;color:#191C1E;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1>App fora do ar</h1><p>A hospedagem deste app não está ativa. Se ele é seu, renove a hospedagem na Dohko IA.</p><a style="color:#256489" href="/">Abrir a Dohko IA</a></div>`);
    }
    const html = injectSdk(r.rows[0].published_html, sdkTags(`/apps/live/${slug}`, "live"));
    return reply.header("cache-control", "public, max-age=60").send(html);
  });

  // ---------- Front (SPA) ----------

  if (d.webDir && existsSync(d.webDir)) {
    app.register(fastifyStatic, {
      root: d.webDir,
      wildcard: false,
      // arquivos do Vite têm hash no nome: o navegador guarda por 1 ano e não pergunta de novo;
      // o index.html é sempre conferido, para cada versão nova chegar na hora
      setHeaders: (res, path) => {
        if (/[\\/]assets[\\/]/.test(path)) res.header("cache-control", "public, max-age=31536000, immutable");
        else if (/(index\.html|sw\.js|manifest\.webmanifest)$/.test(path)) res.header("cache-control", "no-cache");
        // app instalável (Windows, Mac, celular): o service worker vale para o site todo
        if (path.endsWith("sw.js")) res.header("service-worker-allowed", "/");
        if (path.endsWith(".webmanifest")) res.header("content-type", "application/manifest+json; charset=utf-8");
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/") && !INTERNAL.some((p) => req.url.startsWith(p))) {
        return reply.header("cache-control", "no-cache").sendFile("index.html");
      }
      return reply.code(404).send({ error: "NAO_ENCONTRADO" });
    });
  }

  app.post("/billing/checkout", async (req) => {
    const b = z.object({ workspaceId: z.string(), planId: z.string() }).parse(req.body);
    return { url: await createPlanCheckout(billing(), b.workspaceId, b.planId) };
  });

  app.post("/billing/topup", async (req) => {
    const b = z.object({ workspaceId: z.string(), credits: z.number().int() }).parse(req.body);
    return { url: await createTopupCheckout(billing(), b.workspaceId, b.credits) };
  });

  app.post("/webhooks/stripe", async (req, reply) => {
    const deps = billing();
    const sig = req.headers["stripe-signature"];
    let event: Stripe.Event;
    try {
      event = deps.stripe.webhooks.constructEvent(req.rawBody ?? Buffer.alloc(0), String(sig ?? ""), d.stripeWebhookSecret ?? "");
    } catch {
      return reply.code(400).send({ error: "ASSINATURA_INVALIDA" });
    }
    const result = await handleStripeEvent(deps, event);
    req.log.info({ type: event.type, result }, "stripe webhook");
    return { received: true, result };
  });

  return app;
}
