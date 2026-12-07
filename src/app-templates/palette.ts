/**
 * Paleta de cores padrão Dohko UI para os apps do construtor (modelos prontos e apps gerados).
 * Valores tirados do kit oficial (web/src/dohko: dohko-next.css no claro, dohko-ui.css no escuro),
 * com os nomes em português que os apps já usam (--cor, --fundo, --texto…).
 * Regras do kit: azul = ação, verde = deu certo, amarelo = esperando, vermelho = falhou;
 * todo texto com contraste AA (4.5:1 ou mais). A cor do negócio (CONFIG.cor) substitui só --cor.
 * Fonte única: o CSS dos modelos e a instrução do construtor saem daqui.
 */

export type PaletteToken =
  | "cor" | "cor-txt" | "fundo" | "card" | "suave" | "titulo" | "texto" | "muted" | "linha" | "linha-forte"
  | "ok" | "ok-bg" | "ok-txt" | "aviso" | "aviso-bg" | "aviso-txt" | "erro" | "erro-bg" | "erro-txt"
  | "info" | "info-bg" | "info-txt" | "zap" | "sombra" | "sombra-alta";

/** Azul de ação do Dohko UI Next: cor padrão quando o negócio não escolheu outra. */
export const DOHKO_ACTION = "#256489";

export const DOHKO_PALETTE: { light: Record<PaletteToken, string>; dark: Record<PaletteToken, string> } = {
  light: {
    cor: DOHKO_ACTION, "cor-txt": "#FFFFFF",
    fundo: "#F3F3F6", card: "#FFFFFF", suave: "#EDEEF0",
    titulo: "#191C1E", texto: "#242628", muted: "#41474D", linha: "#D7DDE4", "linha-forte": "#BCC2C8",
    ok: "#15803D", "ok-bg": "#DCFCE7", "ok-txt": "#166534",
    aviso: "#B45309", "aviso-bg": "#FEF3C7", "aviso-txt": "#92400E",
    erro: "#DC2626", "erro-bg": "#FEE2E2", "erro-txt": "#991B1B",
    info: "#0369A1", "info-bg": "#E0F2FE", "info-txt": "#075985",
    zap: "#0E8048",
    sombra: "0 1px 2px rgba(15, 23, 42, 0.06)", "sombra-alta": "0 -4px 14px rgba(15, 23, 42, 0.08)",
  },
  dark: {
    cor: "#0B7FB5", "cor-txt": "#FFFFFF",
    fundo: "#0B1220", card: "#131C2E", suave: "#18233A",
    titulo: "#F1F5F9", texto: "#E2E8F0", muted: "#94A3B8", linha: "#243149", "linha-forte": "#33425F",
    ok: "#4ADE80", "ok-bg": "rgba(34, 197, 94, 0.14)", "ok-txt": "#86EFAC",
    aviso: "#FBBF24", "aviso-bg": "rgba(245, 158, 11, 0.14)", "aviso-txt": "#FCD34D",
    erro: "#F87171", "erro-bg": "rgba(239, 68, 68, 0.14)", "erro-txt": "#FCA5A5",
    info: "#38BDF8", "info-bg": "rgba(56, 189, 248, 0.14)", "info-txt": "#7DD3FC",
    zap: "#0E8048",
    sombra: "0 8px 24px rgba(0, 0, 0, 0.35)", "sombra-alta": "0 -4px 14px rgba(0, 0, 0, 0.45)",
  },
};

export const DOHKO_FONT = `"Open Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;

const vars = (p: Record<string, string>) =>
  Object.entries(p).map(([k, v]) => `--${k}: ${v};`).join(" ");

/** Bloco CSS com os tokens: claro em :root, escuro só onde o app liga data-theme="dark" no <html> (igual ao kit). */
export function paletteCss(): string {
  return `:root { ${vars(DOHKO_PALETTE.light)} --fonte: ${DOHKO_FONT}; color-scheme: light; }
:root[data-theme="dark"] { ${vars(DOHKO_PALETTE.dark)} color-scheme: dark; }
`;
}

/** Instrução curta para o construtor gerar apps já na paleta (o usuário pode pedir outras cores). */
export function paletteInstruction(): string {
  const p = DOHKO_PALETTE.light;
  return `Cores: use a paleta padrão Dohko UI, a menos que o usuário peça outras cores ou o app já tenha as suas. Declare em :root e use só as variáveis (nada de cor solta no CSS): --cor ${p.cor} (ação, botão principal; texto ${p["cor-txt"]}), --fundo ${p.fundo}, --card ${p.card}, --texto ${p.texto}, --titulo ${p.titulo}, --muted ${p.muted}, --linha ${p.linha}; estados com fundo e texto: sucesso ${p["ok-bg"]}/${p["ok-txt"]}, aviso ${p["aviso-bg"]}/${p["aviso-txt"]}, erro ${p["erro-bg"]}/${p["erro-txt"]}, informação ${p["info-bg"]}/${p["info-txt"]}; botão de WhatsApp ${p.zap}. Fonte Open Sans (com as fontes do sistema de reserva). Mantenha contraste AA (4,5:1) em todo texto.`;
}

/** Contraste WCAG entre duas cores #RRGGBB. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const h = hex.replace("#", "");
    const [r, g, bl] = [0, 2, 4].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
