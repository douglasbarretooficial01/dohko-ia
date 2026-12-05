/**
 * Busca na web no chat: a Dohko pesquisa antes de responder perguntas sobre fatos atuais
 * (preços, cotações, notícias, placares, previsão do tempo) e cita as fontes.
 *
 * Quem pesquisa é o próprio provedor de IA que atende o modelo, sem chave nova:
 * - OpenRouter: plugin "web" (motor Exa por padrão, US$ 0,007 por busca com até 10 resultados);
 * - Anthropic direto: ferramenta web_search do Claude (US$ 0,01 por busca);
 * - OpenAI direto: ferramenta web_search da API Responses (US$ 0,01 por busca), em src/llm/direct.ts;
 * - Gemini direto: grounding com a Busca Google (US$ 0,014 por consulta), em src/llm/direct.ts;
 * - modo simulado: fontes de exemplo, sem custo.
 */

export interface WebSource {
  url: string;
  title: string;
}

/** "auto" = a Dohko decide pela pergunta; "on" = sempre pesquisa; "off" = nunca. */
export type WebSearchMode = "auto" | "on" | "off";

/** Motores do plugin web do OpenRouter e o custo por busca (US$), para estimar e para o painel de margem. */
export const OPENROUTER_WEB_ENGINES = {
  exa: 0.007,
  parallel: 0.005,
  perplexity: 0.005,
} as const;
export type OpenRouterWebEngine = keyof typeof OPENROUTER_WEB_ENGINES;

/** Ferramenta de busca do Claude na API da Anthropic: US$ 10 por 1.000 buscas. */
export const ANTHROPIC_WEB_SEARCH_USD = 0.01;

export const WEB_SEARCH = {
  /** Resultados por busca (o OpenRouter cobra à parte acima de 10). */
  maxResults: 5,
  /** Máximo de buscas por resposta (Claude direto pode buscar mais de uma vez). */
  maxUses: 3,
  /** Tokens de entrada que os resultados costumam somar, para estimar e reservar créditos. */
  approxInputTokens: 4_000,
  /** Fontes guardadas por mensagem. */
  maxSources: 10,
};

/**
 * Pergunta que depende de informação atual? Heurística barata e explicável, como o roteador Dohko One.
 * Na dúvida, não pesquisa: o usuário pode ligar a busca no botão "Web".
 */
const CURRENT = [
  /\b(hoje|agora|neste momento|atualmente|ontem|esta semana|essa semana|este m[eê]s|esse m[eê]s|[uú]ltim[ao]s? (not[ií]cias?|horas|dias))\b/i,
  /\b(not[ií]cias?|manchete|aconteceu|lan[cç]amento|lan[cç]ou|anunciou|resultado d[aoe]s? (jogo|elei[cç][aã]o|sorteio))\b/i,
  /\b(cota[cç][aã]o|d[oó]lar|euro|bitcoin|ibovespa|selic|ipca|infla[cç][aã]o atual|pre[cç]o (atual|de hoje|do|da|de)|quanto (custa|t[aá]|est[aá]))\b/i,
  /\b(placar|jogo d[eo]|quem ganhou|tabela do (brasileir[aã]o|campeonato)|classifica[cç][aã]o d[oa]|pr[oó]ximo jogo)\b/i,
  /\b(previs[aã]o do tempo|vai chover|temperatura em)\b/i,
  /\b(pesquis[ae] (na (web|internet))|busque na (web|internet)|procure na (web|internet)|no google|site oficial|link d[oa])\b/i,
];

export function needsWebSearch(text: string): boolean {
  const t = text.trim();
  if (t.length < 6) return false;
  return CURRENT.some((r) => r.test(t));
}

/** Decide se esta mensagem vai pesquisar. Construtor de apps nunca pesquisa. */
export function shouldSearch(mode: WebSearchMode, kind: "chat" | "build", text: string): boolean {
  if (kind !== "chat" || mode === "off") return false;
  return mode === "on" || needsWebSearch(text);
}

/** Instrução extra do sistema quando a mensagem pesquisa na web (vai junto com a data de hoje). */
export function webSearchNote(now = new Date()) {
  const today = now.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "numeric", month: "long", year: "numeric" });
  return [
    `Hoje é ${today} (horário de Brasília). Esta resposta usa busca na web.`,
    "- Baseie fatos atuais (preços, cotações, notícias, placares, datas) nos resultados da busca, não na sua memória.",
    "- Cite as fontes no texto como links markdown com o nome do site, por exemplo [g1](https://g1.globo.com/...).",
    "- Diga a data da informação quando ela importar e avise se os resultados forem antigos, conflitantes ou insuficientes.",
  ].join("\n");
}

/** Junta fontes sem repetir URL, só http(s), no máximo WEB_SEARCH.maxSources. */
export function mergeSources(into: WebSource[], more: { url?: unknown; title?: unknown }[]): WebSource[] {
  for (const s of more) {
    if (into.length >= WEB_SEARCH.maxSources) break;
    if (typeof s.url !== "string" || !/^https?:\/\//i.test(s.url)) continue;
    if (into.some((x) => x.url === s.url)) continue;
    let title = typeof s.title === "string" && s.title.trim() ? s.title.trim() : "";
    if (!title) {
      try {
        title = new URL(s.url).hostname.replace(/^www\./, "");
      } catch {
        continue;
      }
    }
    into.push({ url: s.url.slice(0, 2_000), title: title.slice(0, 200) });
  }
  return into;
}
