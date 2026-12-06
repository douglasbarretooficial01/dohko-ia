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
  /**
   * Modelos de chat de reserva (IDs do OpenRouter, na ordem de preferência). Quando todos os caminhos
   * do modelo pedido falham antes de responder, a Dohko tenta estes (outro fornecedor), para a pessoa
   * nunca ficar sem resposta só porque um fornecedor caiu ou travou.
   */
  backupModels?: string[];
  /** Tempo máximo até o primeiro pedaço de texto e entre pedaços (ms). */
  timeouts?: { firstChunkMs?: number; idleMs?: number };
  /** Avisa quando um caminho falhou e a Dohko tentou o próximo (para o log). */
  onFallback?: (info: { model: string; from: string; to: string; error: string }) => void;
}

/** Padrões: modelos com raciocínio podem pensar um tempo antes do 1º texto; travado de vez passa disso. */
export const STREAM_TIMEOUTS = { firstChunkMs: 40_000, idleMs: 90_000 };
/** Caminho que falhou ou travou vai para o fim da fila por este tempo (não faz cada pessoa esperar o prazo de novo). */
export const ROUTE_COOLDOWN_MS = 5 * 60_000;
/** Quantos modelos de reserva tentar, no máximo, depois do pedido. */
const MAX_BACKUPS = 2;

const isAbort = (e: unknown, signal?: AbortSignal): boolean => signal?.aborted || (e as Error)?.name === "AbortError" || (e as Error)?.name === "TimeoutError";

export class RoutedProvider implements LLMProvider {
  name: string;
  webSearchUSD: number;
  generateImage?: (opts: ImageOptions) => Promise<ImageResult>;
  private directIds = new Map<string, string>();
  /** "provedor:modelo" → até quando fica no fim da fila depois de falhar. */
  private cooldown = new Map<string, number>();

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

  /** Define os modelos de reserva (ver `backupModels`). */
  setBackups(models: string[]) {
    this.o.backupModels = models;
  }

  canServe(openRouterId: string, kind: "chat" | "image" = "chat") {
    return this.routes(openRouterId, kind).length > 0;
  }

  async stream(opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const vendor = vendorOf(opts.model);
    // outro fornecedor antes (se um caiu, os outros modelos dele costumam cair junto)
    const backups = (this.o.backupModels ?? [])
      .filter((m) => m !== opts.model && this.canServe(m))
      .sort((a, b) => Number(vendorOf(a) === vendor) - Number(vendorOf(b) === vendor))
      .slice(0, MAX_BACKUPS);
    const all = [opts.model, ...backups].flatMap((model) => this.routes(model).map((r) => ({ ...r, requested: model })));
    // caminhos que falharam há pouco vão para o fim (continuam como última opção)
    const now = Date.now();
    const cooling = (r: Route) => (this.cooldown.get(`${r.provider.name}:${r.model}`) ?? 0) > now;
    const attempts = [...all.filter((r) => !cooling(r)), ...all.filter(cooling)];
    if (!attempts.length) throw new ProviderError(`Nenhuma chave configurada atende o modelo ${opts.model}`, 503);
    let lastErr: unknown;
    for (let i = 0; i < attempts.length; i++) {
      const a = attempts[i];
      let started = false;
      try {
        const res = await this.attempt(a, opts, (t) => {
          started = true;
          onDelta(t);
        });
        // terminou sem nenhum texto (ex.: o raciocínio gastou todos os tokens): conta como falha e tenta o próximo
        if (!started && i < attempts.length - 1) throw new ProviderError(`${a.provider.name}: resposta vazia`);
        this.cooldown.delete(`${a.provider.name}:${a.model}`);
        return a.requested === opts.model ? res : { ...res, servedModel: a.requested };
      } catch (e) {
        lastErr = e;
        if (!opts.signal?.aborted && !started) this.cooldown.set(`${a.provider.name}:${a.model}`, Date.now() + ROUTE_COOLDOWN_MS);
        if (started || opts.signal?.aborted || (isAbort(e) && !(e instanceof ProviderError)) || i === attempts.length - 1) throw e;
        const next = attempts[i + 1];
        this.o.onFallback?.({
          model: a.requested,
          from: a.provider.name,
          to: next.requested === a.requested ? next.provider.name : `${next.provider.name} (modelo de reserva ${next.requested})`,
          error: (e as Error).message,
        });
      }
    }
    throw lastErr;
  }

  /**
   * Uma tentativa num caminho, com prazo: sem o 1º pedaço de texto em `firstChunkMs`, ou parado por
   * mais de `idleMs` depois disso, cancela e devolve ProviderError (o que permite trocar de caminho
   * se ainda não começou). Sem isso, um fornecedor travado deixava o chat "pensando" para sempre.
   */
  private async attempt(r: Route, opts: StreamOptions, onDelta: (t: string) => void): Promise<StreamResult> {
    const { firstChunkMs, idleMs } = { ...STREAM_TIMEOUTS, ...this.o.timeouts };
    const ac = new AbortController();
    const onParentAbort = () => ac.abort(opts.signal?.reason);
    if (opts.signal?.aborted) ac.abort(opts.signal.reason);
    else opts.signal?.addEventListener("abort", onParentAbort, { once: true });
    let timedOut: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number, why: string) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = why;
        ac.abort();
      }, ms);
    };
    arm(firstChunkMs, `sem resposta em ${Math.round(firstChunkMs / 1000)} s`);
    try {
      const abortable = new Promise<never>((_, reject) => {
        const fail = () => reject(Object.assign(new Error("abortado"), { name: "AbortError" }));
        if (ac.signal.aborted) fail();
        else ac.signal.addEventListener("abort", fail, { once: true });
      });
      abortable.catch(() => {}); // a corrida pode terminar antes: não vira "unhandled rejection"
      // a corrida garante que o prazo vale mesmo se o provedor ignorar o signal
      return await Promise.race([
        r.provider.stream({ ...opts, model: r.model, signal: ac.signal }, (t) => {
          if (ac.signal.aborted) return;
          arm(idleMs, `parou de responder por ${Math.round(idleMs / 1000)} s`);
          onDelta(t);
        }),
        abortable,
      ]);
    } catch (e) {
      if (timedOut) throw new ProviderError(`${r.provider.name}: ${timedOut}`, 504);
      throw e;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onParentAbort);
      if (!ac.signal.aborted) ac.abort(); // solta a conexão se ainda estiver aberta
    }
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
  /** Só estes fornecedores no chat e no construtor (vazio = todos). Imagens não são afetadas. */
  chatVendors?: string[];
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
  const allowed = (m: ModelInfo) => !keys.chatVendors?.length || keys.chatVendors.includes(vendorOf(m.providerModel) ?? "");
  const okModels = models.filter((m) => allowed(m) && routed.canServe(m.providerModel));
  if (!okModels.length) throw new Error("NENHUM_MODELO_DISPONIVEL: as chaves configuradas (e CHAT_VENDORS) não atendem nenhum modelo do catálogo");
  routed.setBackups(backupOrder(okModels));
  const okImages = imageModels.filter((m) => routed.canServe(m.providerModel, "image"));
  // nenhuma chave gera imagens (ex.: só a da Anthropic): o menu continua, e o chat explica sem cobrar
  if (!okImages.length) {
    routed.generateImage = undefined;
    return { provider: routed, models: okModels, imageModels };
  }
  return { provider: routed, models: okModels, imageModels: okImages };
}

/**
 * Ordem dos modelos de reserva: um de cada fornecedor primeiro (se um fornecedor cai, os outros
 * modelos dele costumam cair junto), do nível intermediário ao mais forte e por fim o rápido.
 */
export function backupOrder(models: ModelInfo[]): string[] {
  const rank = { balanced: 0, deep: 1, fast: 2 } as const;
  const sorted = [...models].sort((a, b) => rank[a.tier] - rank[b.tier]);
  const seen = new Set<string>();
  const first: string[] = [];
  const rest: string[] = [];
  for (const m of sorted) {
    const v = vendorOf(m.providerModel) ?? m.providerModel;
    (seen.has(v) ? rest : first).push(m.providerModel);
    seen.add(v);
  }
  return [...first, ...rest];
}
