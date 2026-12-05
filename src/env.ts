import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  API_KEY: z.string().min(16, "API_KEY precisa de pelo menos 16 caracteres"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  STRIPE_SECRET_KEY: z.string().default(""),
  STRIPE_WEBHOOK_SECRET: z.string().default(""),
  /** JSON: {"pro_100":"price_...","pro_200":"price_..."} */
  STRIPE_PRICES: z.string().default("{}"),
  USD_TO_BRL: z.coerce.number().default(5.5),
  /** Segredo para assinar a sessão de login. Gere com: openssl rand -hex 32 */
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET precisa de pelo menos 32 caracteres"),
  /** Chave do OpenRouter (https://openrouter.ai/keys). Vazia = modo simulado. */
  OPENROUTER_API_KEY: z.string().default(""),
  /** Chave da Anthropic (https://console.anthropic.com): a Dohko responde com o Claude, sem OpenRouter.
   *  Se as duas chaves existirem, o OpenRouter tem preferência (mais modelos). */
  ANTHROPIC_API_KEY: z.string().default(""),
  /** Motor da busca na web do chat pelo OpenRouter (exa, parallel ou perplexity). Com a chave da Anthropic, a busca é a do próprio Claude. */
  WEB_SEARCH_ENGINE: z.enum(["exa", "parallel", "perplexity"]).default("exa"),
  /** E-mail (Resend). Vazio = os e-mails aparecem no log da API. */
  RESEND_API_KEY: z.string().default(""),
  MAIL_FROM: z.string().default("Dohko IA <nao-responda@dohkotechnology.com.br>"),
  /** Login corporativo (opcional). Redirect URI a cadastrar: {APP_URL}/api/auth/sso/google/callback e .../microsoft/callback */
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  MICROSOFT_CLIENT_ID: z.string().default(""),
  MICROSOFT_CLIENT_SECRET: z.string().default(""),
  /** E-mails com acesso ao painel de administração, separados por vírgula. */
  ADMIN_EMAILS: z.string().default(""),
  /** Opcional: catálogo de modelos em JSON (sobrescreve o padrão de src/llm/models.ts). */
  DOHKO_MODELS: z.string().default(""),
  /** Opcional: modelos de geração de imagem em JSON (sobrescreve o padrão de src/llm/images.ts). */
  DOHKO_IMAGE_MODELS: z.string().default(""),
  /** Opcional: ID interno do modelo de imagem usado no automático (padrão: gpt-image). */
  DOHKO_IMAGE_DEFAULT: z.string().default(""),
  /** Opcional: {"fast":"...","balanced":"...","deep":"...","build":"..."} */
  DOHKO_TIER_DEFAULT: z.string().default(""),
  JOBS_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v !== "false"),
});

export const env = schema.parse(process.env);
export const stripePrices: Record<string, string> = JSON.parse(env.STRIPE_PRICES);
