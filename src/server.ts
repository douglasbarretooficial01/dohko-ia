import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";
import { buildApp } from "./app.js";
import { CONFIG } from "./credits/config.js";
import { CreditEngine } from "./credits/engine.js";
import { PostgresRepo } from "./credits/pg-repo.js";
import { migrate } from "./db/migrate.js";
import { createPool } from "./db/pool.js";
import { env, stripePrices } from "./env.js";
import { startJobs } from "./jobs.js";
import { DEFAULT_MODELS, ModelCatalog, resolveTierDefaults, TIER_DEFAULT } from "./llm/models.js";
import { DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_MODELS, ImageCatalog } from "./llm/images.js";
import { setupProviders } from "./llm/routing.js";
import { ResendMailer } from "./mail.js";
import { ssoProvidersFromEnv } from "./routes/sso.js";
import { buildConfigStatus } from "./config-status.js";

CONFIG.usdToBrl = env.USD_TO_BRL;
CONFIG.downloadCredits = env.DOWNLOAD_CREDITS;
CONFIG.githubCredits = env.GITHUB_CREDITS;
CONFIG.hostingMonthlyBRL = env.HOSTING_PRICE_BRL;

const pool = createPool(env.DATABASE_URL);
await migrate(pool);

// Provedor de IA: chaves diretas (Anthropic, OpenAI, Gemini) e/ou OpenRouter, com troca automática
// de caminho quando um falha antes de responder. Sem nenhuma chave: modo simulado.
// Os catálogos ficam só com o que as chaves configuradas atendem.
const setup = setupProviders(
  {
    openrouterKey: env.OPENROUTER_API_KEY,
    anthropicKey: env.ANTHROPIC_API_KEY,
    openaiKey: env.OPENAI_API_KEY,
    geminiKey: env.GEMINI_API_KEY,
    appUrl: env.APP_URL,
    webSearchEngine: env.WEB_SEARCH_ENGINE,
    chatVendors: env.CHAT_VENDORS,
  },
  env.DOHKO_MODELS ? JSON.parse(env.DOHKO_MODELS) : DEFAULT_MODELS,
  env.DOHKO_IMAGE_MODELS ? JSON.parse(env.DOHKO_IMAGE_MODELS) : DEFAULT_IMAGE_MODELS,
  (f) => console.warn(`provedor de IA: ${f.from} falhou com ${f.model} (${f.error.slice(0, 160)}); tentando ${f.to}`),
);
const provider = setup.provider;
const wantedTiers = env.DOHKO_TIER_DEFAULT ? { ...TIER_DEFAULT, ...JSON.parse(env.DOHKO_TIER_DEFAULT) } : TIER_DEFAULT;
const catalog = new ModelCatalog(setup.models, resolveTierDefaults(setup.models, wantedTiers));
const imageCatalog = new ImageCatalog(setup.imageModels, env.DOHKO_IMAGE_DEFAULT || DEFAULT_IMAGE_MODEL);

const engine = new CreditEngine(new PostgresRepo(pool));
const app = buildApp({
  pool,
  engine,
  apiKey: env.API_KEY,
  stripe: env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : undefined,
  stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
  stripePrices,
  appUrl: env.APP_URL,
  logger: true,
  catalog,
  imageCatalog,
  provider,
  sessionSecret: env.SESSION_SECRET,
  secureCookies: env.APP_URL.startsWith("https://"),
  adminEmails: env.ADMIN_EMAILS.split(","),
  ssoProviders: ssoProvidersFromEnv(env),
  configStatus: () =>
    buildConfigStatus({
      nodeEnv: env.NODE_ENV,
      appUrl: env.APP_URL,
      providerName: provider.name,
      imagesAvailable: !!provider.generateImage,
      stripeSecretKey: env.STRIPE_SECRET_KEY,
      stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
      resendApiKey: env.RESEND_API_KEY,
      mailFrom: env.MAIL_FROM,
      ssoProviders: ssoProvidersFromEnv(env).map((p) => p.label),
      adminEmails: env.ADMIN_EMAILS.split(",").map((e) => e.trim()).filter(Boolean),
    }),
  mailer: env.RESEND_API_KEY ? new ResendMailer(env.RESEND_API_KEY, env.MAIL_FROM) : undefined,
  webDir: join(dirname(fileURLToPath(import.meta.url)), "../web/dist"),
});

app.log.info(
  `provedor de IA: ${provider.name}${provider.name === "mock" ? " (modo simulado — rode sh scripts/configurar.sh e cole a chave da Anthropic, OpenAI, Gemini ou OpenRouter)" : ""} · modelos: ${catalog.models.map((m) => m.id).join(", ")} · imagens: ${provider.generateImage ? imageCatalog.models.map((m) => m.id).join(", ") : "indisponível"}`,
);

const timer = env.JOBS_ENABLED ? startJobs(pool, engine) : undefined;

const shutdown = async () => {
  if (timer) clearInterval(timer);
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
