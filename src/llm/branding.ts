/**
 * Marca única para o cliente: no portal só aparece "Dohko IA Online" (decisão do dono, 05/12/2026).
 * Nenhum nome de fornecedor ou modelo de terceiros (Claude, GPT, Gemini, Nano Banana, FLUX, OpenRouter…)
 * pode chegar ao navegador do cliente: seletor de modelos, menu de imagem, selo da resposta, mensagens.
 *
 * Os catálogos (ModelCatalog e ImageCatalog) passam cada modelo por aqui ao serem montados: `label`,
 * `vendor` e `description` viram os nomes Dohko, e o nome real fica em `providerLabel`/`providerVendor`
 * só para uso interno (logs). O painel de margem (só administradores da Dohko) continua vendo o ID interno.
 *
 * Modelo novo no catálogo (ou vindo de DOHKO_MODELS / DOHKO_IMAGE_MODELS) sem nome aqui recebe um nome
 * genérico pelo nível ("Dohko Rápido", "Dohko Imagem 2"…), nunca o nome do fornecedor.
 */

export const BRAND = "Dohko IA Online";

interface PublicName {
  label: string;
  description: string;
}

/** Modelos de texto, pelo ID interno. */
export const PUBLIC_MODEL_NAMES: Record<string, PublicName> = {
  "claude-haiku": { label: "Dohko Ágil", description: "Rápido e barato para perguntas do dia a dia" },
  "gpt-luna": { label: "Dohko Leve", description: "Respostas rápidas e econômicas" },
  "gpt-terra": { label: "Dohko Equilibrado", description: "Equilíbrio entre qualidade e custo; ótimo com imagens" },
  "gemini-flash": { label: "Dohko Documentos", description: "Rápido, com contexto longo para documentos grandes" },
  "claude-sonnet": { label: "Dohko Avançado", description: "Excelente em escrita, análise e construção de apps" },
  "gpt-sol": { label: "Dohko Raciocínio", description: "Raciocínio forte para tarefas complexas" },
  "gemini-carbon": { label: "Dohko Multimídia", description: "Raciocínio avançado com arquivos, áudio e vídeo" },
};

/** Modelos de imagem, pelo ID interno. */
export const PUBLIC_IMAGE_MODEL_NAMES: Record<string, PublicName> = {
  "gpt-image": { label: "Dohko Imagem Texto", description: "Barato e ótimo com texto escrito na imagem (preços, nomes, placas)" },
  "nano-banana": { label: "Dohko Imagem Edição", description: "O mais usado: ótimo para editar fotos e manter o produto igual" },
  "flux-pro": { label: "Dohko Imagem Foto", description: "Fotos realistas de produtos, pessoas e ambientes" },
  seedream: { label: "Dohko Imagem Banner", description: "Imagens grandes e detalhadas, boas para banners" },
  "recraft-flash": { label: "Dohko Imagem Econômica", description: "O mais econômico: ilustrações, ícones e artes simples" },
  "nano-banana-pro": { label: "Dohko Imagem Pro", description: "Máxima qualidade e texto perfeito; o mais caro" },
};

const TIER_NAME: Record<string, string> = { fast: "Rápido", balanced: "Equilibrado", deep: "Avançado" };
const TIER_DESCRIPTION: Record<string, string> = {
  fast: "Rápido e econômico para o dia a dia",
  balanced: "Equilíbrio entre qualidade e custo",
  deep: "Para tarefas complexas",
};

/** Nomes de fornecedores/modelos que nunca podem aparecer para o cliente (usado nos testes e no fallback). */
export const FORBIDDEN_BRANDS =
  /\b(claude|anthropic|gpt|chatgpt|openai|gemini|google ai|nano ?banana|flux|black forest|seedream|bytedance|recraft|openrouter|sonnet|haiku|opus|llama|meta ai|mistral|deepseek|grok|xai|qwen|exa)\b/i;

export interface Branded {
  label: string;
  vendor: string;
  description: string;
  providerLabel: string;
  providerVendor: string;
}

/**
 * Troca os nomes visíveis de uma lista de modelos pelos nomes Dohko. Garante nomes únicos
 * (o cliente precisa distinguir as opções) e nunca deixa passar nome de fornecedor.
 */
export function brandModels<T extends { id: string; label: string; vendor: string; description: string; tier?: string }>(
  models: T[],
  names: Record<string, PublicName>,
  kind: "text" | "image",
): (T & Branded)[] {
  const used = new Set<string>();
  const unique = (base: string) => {
    let label = base;
    for (let n = 2; used.has(label); n++) label = `${base} ${n}`;
    used.add(label);
    return label;
  };
  // nomes fixos primeiro, para que os genéricos não "roubem" um nome conhecido
  for (const m of models) if (names[m.id]) used.add(names[m.id].label);
  return models.map((m) => {
    const known = names[m.id];
    const fallbackLabel = kind === "image" ? "Dohko Imagem" : `Dohko ${TIER_NAME[m.tier ?? ""] ?? "IA"}`;
    const fallbackDescription = kind === "image" ? "Geração de imagens da Dohko" : (TIER_DESCRIPTION[m.tier ?? ""] ?? "Modelo da Dohko");
    const label = known ? known.label : unique(fallbackLabel);
    const desc = known?.description ?? (FORBIDDEN_BRANDS.test(m.description) ? fallbackDescription : m.description || fallbackDescription);
    return { ...m, label, vendor: BRAND, description: desc, providerLabel: m.label, providerVendor: m.vendor };
  });
}
