/**
 * Vários provedores ao mesmo tempo, sem depender de nenhum.
 *
 * Cada modelo do catálogo tem o ID do OpenRouter ("fornecedor/modelo"). O prefixo diz qual chave
 * direta o atende (anthropic → Claude, openai → GPT e GPT Image, google → Gemini e Nano Banana).
 * Ordem de tentativa: chave direta do fornecedor → OpenRouter (se houver chave). A direta vem antes
 * porque não paga a taxa do OpenRouter.
 *
 * Troca de caminho só quando o erro vem ANTES do primeiro pedaço de texto (fora do ar, limite,
 * chave recusada, modelo inexistente): com a resposta já começando, trocar duplicaria o texto, então
 * o erro sobe e a rota cobra só o que foi gerado (regra dos créditos). Cancelamento nunca troca.
 */
import { AnthropicProvider, MockProvider, OpenRouterProvider, ProviderError, type ImageOptions, type ImageResult, type LLMProvider, type StreamOptions, type StreamResult } from "./provider.js";
import { GeminiProvider, OpenAIProvider } from "./direct.js";
import type { ModelInfo } from "./models.js";
import type { ImageModelInfo } from "./images.js";

export type Vendor = "anthropic" | "openai" | "google";
export const VENDORS: Vendor[] = ["anthropic", "openai", "google"];

/** Fornecedor do modelo pelo prefixo do ID do OpenRouter ("anthropic/claude-sonnet-5.5" → anthropic). */
export function vendorOf(openRouterId: string): Vendor | null {
  const v = openRouterId.split("/")[0];
  return (VENDORS as string[]).includes(v) ? (v as Vendor) : null;
}

/**
 * ID na API do próprio fornecedor. Regra: tira o prefixo; no Claude os pontos da versão viram hífen
 * ("anthropic/claude-sonnet-5.5" → "claude-sonnet-5-5"). O campo `direct` do catálogo tem preferência.
 */
export function directModelId(m: { providerModel: string; direct?: string }): string | null {
  const vendor = vendorOf(m.providerModel);
  if (!vendor) return null;
  if (m.direct) return m.direct;
  const id = m.providerModel.slice(vendor.length + 1);
  return vendor === "anthropic" ? id.replace(/\./g, "-") : id;
}

interface Route {
  provider: LLMProvider;
  model: string;
}

export interface RoutedOptions {
  direct: Partial<Record<Vendor, LLMProvider>>;
  openrouter?: LLMProvider;
  /** Modelos de chat e de imagem (para achar o ID direto de cada um). */
  models: { providerModel: string; direct?: string }[];
  /** Avisa quando um caminho falhou e a Dohko tentou o próximo (para o log). */
  onFallback?: (info: { model: string; from: string; to: string; error: string }) => void;
}

const isAbort = (e: unknown, signal?: AbortSignal) => signal?.aborted || (e as Error)?.name === "AbortError" || (e as Error)?.name === "TimeoutError";

export class RoutedProvider implements LLMProvider {
  name: string;
  webSearchUSD: number;
  generateImage?: (opts: ImageOptions) => Promise<ImageResult>;
  private directIds = new Map<string, string>();

  constructor(private o: RoutedOptions) {
    const all = [...VENDORS.map((v) => o.direct[v]).filter((p): p is LLMProvider => !!p), ...(o.openrouter ? [o.openrouter] : [])];
    if (!all.length) throw new Error("NENHUM_PROVEDOR");
    this.name = all.map((p) => p.name).join("+");
    // para estimar e reservar: a busca mais cara entre os caminhos (sobra volta no settle)
    this.webSearchUSD = Math.max(...all.map((p) => p.webSearchUSD ?? 0));
    for (const m of o.models) {
      const id = directModelId(m);
      if (id) this.directIds.set(m.providerModel, id);
    }
    if (all.some((p) => p.generateImage)) this.generateImage = (opts) => this.image(opts);
  }

  /** Caminhos que atendem este modelo, na ordem de tentativa. */
  routes(openRouterId: string, kind: "chat" | "image" = "chat"): Route[] {
    const out: Route[] = [];
    const vendor = vendorOf(openRouterId);
    const direct = vendor ? this.o.direct[vendor] : undefined;
    const directId = this.directIds.get(openRouterId) ?? (vendor ? directModelId({ providerModel: openRouterId }) : null);
    if (direct && directId && (kind === "chat" || direct.generateImage)) out.push({ provider: direct, model: directId });
    if (this.o.openrouter && (kind === "chat" || this.o.openrouter.generateImage)) out.push({ provider: this.o.openrouter, model: openRouterId });
    return out;
  }

  canServe(openRouterId: string, kind: "chat" | "image" = "chat") {
    return this.routes(openRouterId, kind).length > 0;
  }

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const routes = this.routes(opts.model);
    if (!routes.length) throw new ProviderError(`Nenhuma chave configurada atende o modelo ${opts.model}`, 503);
    let lastErr: unknown;
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i];
      let started = false;
      try {
        return await r.provider.stream({ ...opts, model: r.model }, (t) => {
          started = true;
          onDelta(t);
        });
      } catch (e) {
        lastErr = e;
        if (started || isAbort(e, opts.signal) || i === routes.length - 1) throw e;
        this.o.onFallback?.({ model: opts.model, from: r.provider.name, to: routes[i + 1].provider.name, error: (e as Error).message });
      }
    }
    throw lastErr;
  }

  private async image(opts: ImageOptions): Promise<ImageResult> {
    const routes = this.routes(opts.model, "image");
    if (!routes.length) throw new ProviderError(`Nenhuma chave configurada gera imagens com ${opts.model}`, 503);
    let lastErr: unknown;
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i];
      try {
        const res = await r.provider.generateImage!({ ...opts, model: r.model });
        if (res.images.length || i === routes.length - 1) return res;
        lastErr = new ProviderError(`${r.provider.name}: nenhuma imagem devolvida`);
      } catch (e) {
        lastErr = e;
        if (isAbort(e, opts.signal) || i === routes.length - 1) throw e;
      }
      this.o.onFallback?.({ model: opts.model, from: r.provider.name, to: routes[i + 1].provider.name, error: (lastErr as Error).message });
    }
    throw lastErr;
  }
}

export interface ProviderKeys {
  openrouterKey?: string;
  anthropicKey?: string;
  openaiKey?: string;
  geminiKey?: string;
  appUrl?: string;
  webSearchEngine?: ConstructorParameters<typeof OpenRouterProvider>[3];
}

/**
 * Monta o provedor a partir das chaves do .env e filtra os catálogos para o que dá para atender.
 * Sem nenhuma chave: modo simulado com os catálogos completos.
 */
export function setupProviders(
  keys: ProviderKeys,
  models: ModelInfo[],
  imageModels: ImageModelInfo[],
  onFallback?: RoutedOptions["onFallback"],
): { provider: LLMProvider; models: ModelInfo[]; imageModels: ImageModelInfo[] } {
  const direct: Partial<Record<Vendor, LLMProvider>> = {};
  if (keys.anthropicKey) direct.anthropic = new AnthropicProvider(keys.anthropicKey);
  if (keys.openaiKey) direct.openai = new OpenAIProvider(keys.openaiKey);
  if (keys.geminiKey) direct.google = new GeminiProvider(keys.geminiKey);
  const openrouter = keys.openrouterKey ? new OpenRouterProvider(keys.openrouterKey, keys.appUrl, undefined, keys.webSearchEngine) : undefined;
  if (!openrouter && !Object.keys(direct).length) return { provider: new MockProvider(), models, imageModels };

  const routed = new RoutedProvider({ direct, openrouter, models: [...models, ...imageModels], onFallback });
  const okModels = models.filter((m) => routed.canServe(m.providerModel));
  if (!okModels.length) throw new Error("NENHUM_MODELO_DISPONIVEL: as chaves configuradas não atendem nenhum modelo do catálogo");
  const okImages = imageModels.filter((m) => routed.canServe(m.providerModel, "image"));
  // nenhuma chave gera imagens (ex.: só a da Anthropic): o menu continua, e o chat explica sem cobrar
  if (!okImages.length) {
    routed.generateImage = undefined;
    return { provider: routed, models: okModels, imageModels };
  }
  return { provider: routed, models: okModels, imageModels: okImages };
}
