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
  /** Créditos cobrados para baixar o código de um app (por versão; 0 = grátis). Publicar na Dohko é sempre grátis. */
  DOWNLOAD_CREDITS: z.coerce.number().min(0).max(1000).default(5),
  /** Créditos para enviar o código de um app ao GitHub (por versão; 0 = grátis). */
  GITHUB_CREDITS: z.coerce.number().min(0).max(1000).default(5),
  /** Hospedagem de cada app publicado, em R$ por mês (0 = grátis). */
  HOSTING_PRICE_BRL: z.coerce.number().min(0).max(10000).default(59),
  /** Segredo para assinar a sessão de login. Gere com: openssl rand -hex 32 */
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET precisa de pelo menos 32 caracteres"),
  /** Chaves de IA, todas opcionais (nenhuma = modo simulado). Cada modelo vai primeiro pela chave direta do
   *  fornecedor dele e, se ela falhar antes de responder, pelo OpenRouter. Ver src/llm/routing.ts. */
  /** Anthropic (https://console.anthropic.com): Claude. */
  ANTHROPIC_API_KEY: z.string().default(""),
  /** OpenAI (https://platform.openai.com/api-keys): GPT e GPT Image. */
  OPENAI_API_KEY: z.string().default(""),
  /** Google Gemini (https://aistudio.google.com/apikey, com faturamento ativo): Gemini e Nano Banana. */
  GEMINI_API_KEY: z.string().default(""),
  /** OpenRouter (https://openrouter.ai/keys): todos os modelos numa chave só; reserva das chaves diretas e único caminho para FLUX, Seedream e Recraft. */
  OPENROUTER_API_KEY: z.string().default(""),
  /** Motor da busca na web pelo OpenRouter (exa, parallel ou perplexity). Pelas chaves diretas, a busca é a do próprio fornecedor. */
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
  /**
   * Opcional: só estes fornecedores respondem no chat e no construtor, separados por vírgula
   * (anthropic, openai, google). Vazio = todos os que têm chave. Não afeta a geração de imagens.
   */
  CHAT_VENDORS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)),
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
