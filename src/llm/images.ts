/**
 * Geração de imagens no chat: a pessoa pede "crie uma imagem de…" (ou liga o botão "Imagem")
 * e a Dohko devolve a imagem na conversa, cobrando créditos pelo custo real.
 *
 * Quem gera: a chave direta do fornecedor do modelo (OPENAI_API_KEY para o GPT Image, GEMINI_API_KEY
 * para o Nano Banana) e, como reserva ou para os outros modelos (FLUX, Seedream, Recraft), o OpenRouter
 * (POST /api/v1/images, custo exato em usage.cost). Pela chave direta o custo é o estUSD do catálogo.
 * O Claude não gera imagens: só com a chave da Anthropic, o chat explica isso e não cobra nada.
 * Modo simulado: imagem de exemplo, sem custo.
 */
import { deflateSync } from "node:zlib";
import { brandModels, PUBLIC_IMAGE_MODEL_NAMES, type Branded } from "./branding.js";

export interface ImageModelInfo {
  /** ID interno da Dohko (vai para o banco e para o front). */
  id: string;
  label: string;
  vendor: string;
  description: string;
  /** ID do modelo no OpenRouter. O prefixo diz se uma chave direta gera (openai, google); os outros só pelo OpenRouter. */
  providerModel: string;
  /** Opcional: ID na API do próprio fornecedor, quando não segue a regra de directModelId. */
  direct?: string;
  /** Custo estimado de uma imagem 1K em US$ (para estimar e reservar; o custo real vem do OpenRouter). */
  estUSD: number;
  /** Aceita imagens de referência (editar foto enviada ou a imagem anterior). */
  edits: boolean;
}

/**
 * Catálogo padrão. IDs e preços da coleção de imagens do OpenRouter e do comparativo deles
 * (1024 px, set/2026), conferidos em 05/12/2026. `npm run check:models` confere de novo.
 * Sobrescreva sem mexer no código com DOHKO_IMAGE_MODELS (JSON com a mesma estrutura).
 */
export const DEFAULT_IMAGE_MODELS: ImageModelInfo[] = [
  {
    id: "gpt-image",
    label: "GPT Image 2",
    vendor: "OpenAI",
    description: "Barato e ótimo com texto escrito na imagem (preços, nomes, placas)",
    providerModel: "openai/gpt-image-2",
    estUSD: 0.015,
    edits: true,
  },
  {
    id: "nano-banana",
    label: "Nano Banana 2",
    vendor: "Google",
    description: "O mais usado: ótimo para editar fotos e manter o produto igual",
    providerModel: "google/gemini-3.1-flash-image",
    estUSD: 0.07,
    edits: true,
  },
  {
    id: "flux-pro",
    label: "FLUX.2 Pro",
    vendor: "Black Forest Labs",
    description: "Fotos realistas de produtos, pessoas e ambientes",
    providerModel: "black-forest-labs/flux.2-pro",
    estUSD: 0.03,
    edits: true,
  },
  {
    id: "seedream",
    label: "Seedream 5.5",
    vendor: "ByteDance",
    description: "Imagens grandes e detalhadas, boas para banners",
    providerModel: "bytedance-seed/seedream-5-5",
    estUSD: 0.04,
    edits: true,
  },
  {
    id: "recraft-flash",
    label: "Recraft Flash",
    vendor: "Recraft",
    description: "O mais econômico: ilustrações, ícones e artes simples",
    providerModel: "recraft/recraft-v4.1-flash-v2",
    estUSD: 0.008,
    edits: false,
  },
  {
    id: "nano-banana-pro",
    label: "Nano Banana Pro",
    vendor: "Google",
    description: "Máxima qualidade e texto perfeito; o mais caro",
    providerModel: "google/gemini-3-pro-image",
    estUSD: 0.14,
    edits: true,
  },
];

/** Modelo usado quando a pessoa deixa no automático. */
export const DEFAULT_IMAGE_MODEL = "gpt-image";

export const ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

/** "auto" = a Dohko decide pela mensagem; "on" = a mensagem vira imagem; "off" = nunca gera. */
export type ImageMode = "auto" | "on" | "off";

export const IMAGE_GEN = {
  /** Resolução pedida (1K ≈ 1024 px: suficiente para post e WhatsApp, e é o degrau mais barato). */
  resolution: "1K",
  /** Imagens de referência no máximo (anexos + imagem anterior). */
  maxReferences: 4,
  /** Formatos aceitos de volta (nada de SVG: poderia rodar script se aberto direto no navegador). */
  allowedMime: ["image/png", "image/jpeg", "image/webp"],
  /** Tamanho máximo de uma imagem gerada guardada no banco. */
  maxBytes: 12 * 1024 * 1024,
};

export class ImageCatalog {
  private byId = new Map<string, ImageModelInfo & Branded>();
  /** Modelos com os nomes Dohko em label/vendor/description (o cliente só vê "Dohko IA Online"). */
  public models: (ImageModelInfo & Branded)[];
  constructor(models: ImageModelInfo[] = DEFAULT_IMAGE_MODELS, public defaultId = DEFAULT_IMAGE_MODEL) {
    this.models = brandModels(models, PUBLIC_IMAGE_MODEL_NAMES, "image");
    for (const m of this.models) this.byId.set(m.id, m);
    if (!this.byId.has(defaultId)) {
      if (!models.length) throw new Error("CATALOGO_DE_IMAGENS_VAZIO");
      this.defaultId = models[0].id;
    }
  }
  get(id: string) {
    return this.byId.get(id);
  }
  get default() {
    return this.byId.get(this.defaultId)!;
  }
  list() {
    return this.models.map(({ providerModel: _p, providerLabel: _l, providerVendor: _v, ...m }) => m);
  }
}

// ---------------------------------------------------------------------------
// Quando gerar imagem (heurística barata e explicável, como a busca na web)
// ---------------------------------------------------------------------------

const VERB = String.raw`(gere|gerar|gera|crie|criar|cria|fa[cç]a|fazer|faz|desenhe|desenhar|desenha|ilustre|ilustrar|produza|produzir|monte|montar|me (d[eê]|mande|manda|envie))`;
const NOUN = String.raw`(imagem|imagens|foto|fotos|fotografia|ilustra[cç][aã]o|ilustra[cç][oõ]es|desenho|logo|logotipo|logomarca|banner|arte|mascote|[ií]cone|figura|wallpaper|papel de parede|thumbnail|capa)`;
// \b não entende acento ("dê", "ícone"): limites de palavra com \p{L}
const ASK_IMAGE = new RegExp(String.raw`(?<!\p{L})${VERB}(?!\p{L})[^.?!\n]{0,40}?(?<!\p{L})${NOUN}(?!\p{L})`, "iu");
/** "Uma imagem de um gato astronauta", "foto de um hambúrguer artesanal" no começo da frase. */
const STARTS_IMAGE = new RegExp(String.raw`^\s*(uma?\s+)?(imagem|foto|ilustra[cç][aã]o|desenho|logo|logotipo|banner)\s+(de|do|da|para|com)\b`, "i");
/** Pedidos que falam de imagem mas querem texto: "descreva esta imagem", "o que tem na foto". */
const ABOUT_IMAGE = /\b(descrev[ae]|analis[ae]|leia|explique|o que (tem|h[aá]|aparece)|legenda para|texto para|prompt para)\b/i;
/** Ajuste da imagem anterior: "agora deixe o fundo azul", "troque a cor da camiseta". */
const EDIT = /^\s*(agora\s+)?(mude|muda|mudar|troque|troca|trocar|deixe|deixa|coloque|coloca|ponha|tire|tira|remova|remove|adicione|adiciona|acrescente|ajuste|ajusta|altere|altera|aumente|diminua|refa[cç]a|fa[cç]a (de novo|outra|mais)|mais |menos |sem |com )/i;

export function wantsImage(text: string): boolean {
  const t = text.trim();
  if (t.length < 6 || ABOUT_IMAGE.test(t)) return false;
  return ASK_IMAGE.test(t) || STARTS_IMAGE.test(t);
}

export function looksLikeImageEdit(text: string): boolean {
  return EDIT.test(text) && !ABOUT_IMAGE.test(text);
}

/**
 * Decide se esta mensagem gera imagem. Construtor de apps nunca gera.
 * `previousWasImage`: a última resposta da conversa foi uma imagem (aí "agora deixe o fundo azul" também gera).
 */
export function shouldGenerateImage(mode: ImageMode, kind: "chat" | "build", text: string, previousWasImage = false): boolean {
  if (kind !== "chat" || mode === "off") return false;
  if (mode === "on") return true;
  return wantsImage(text) || (previousWasImage && looksLikeImageEdit(text));
}

/** Texto que acompanha a imagem na conversa (guardado como a resposta da Dohko). */
export function imageReply(prompt: string, model: ImageModelInfo, aspect: AspectRatio, edited: boolean) {
  const p = prompt.replace(/\s+/g, " ").trim().slice(0, 300);
  return `${edited ? "Ajustei a imagem" : "Criei a imagem"} com o **${model.label}** (formato ${aspect}): _${p.replace(/[_*`]/g, "")}_\n\nPara mudar algo, é só pedir, por exemplo: "agora deixe o fundo branco".`;
}

/**
 * Mensagem para o cliente quando nenhuma chave configurada gera imagens (ex.: só a da Anthropic). Não cobra nada.
 * Regra do dono: o cliente só vê o nome "Dohko IA Online", nunca o de outra IA ou fornecedor. Quem
 * administra vê o motivo no log ao subir ("imagens: indisponível") e em GET /api/admin/status.
 */
export const NO_IMAGE_PROVIDER_REPLY = [
  "A criação de imagens ainda não está ativada na **Dohko IA Online**.",
  "",
  "Assim que for liberada, é só pedir de novo. Nenhum crédito foi cobrado.",
].join("\n");

// ---------------------------------------------------------------------------
// Imagem do modo simulado: PNG com degradê dourado (sem texto, sem dependências)
// ---------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

/** Tamanho em pixels do PNG simulado para cada formato (lado maior = 512). */
export function mockSize(aspect: AspectRatio): [number, number] {
  const [w, h] = aspect.split(":").map(Number);
  return w >= h ? [512, Math.round((512 * h) / w)] : [Math.round((512 * w) / h), 512];
}

export function mockImagePng(aspect: AspectRatio = "1:1"): Buffer {
  const [w, h] = mockSize(aspect);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0; // filtro "none"
    for (let x = 0; x < w; x++) {
      const t = (x / w + y / h) / 2;
      const i = row + 1 + x * 3;
      raw[i] = Math.round(15 + t * 236); // de #0f172a (azul-escuro) a #fbbf24 (dourado)
      raw[i + 1] = Math.round(23 + t * 168);
      raw[i + 2] = Math.round(42 - t * 6);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
