/**
 * Paleta "Cores" do padrão Dohko UI (dohko-tema.js do pacote dohko-ui-padrao): cada pessoa escolhe a cor
 * do menu lateral e do fundo. Mesmas cores, mesmas regras e mesmas chaves do localStorage do padrão
 * (dk-cor-menu, dk-cor-fundo), então a escolha vale igual em todos os sistemas Dohko no mesmo endereço.
 * - Texto do menu troca sozinho: branco em cor escura ou viva, escuro em cor clara (data-dk-menu no <html>).
 * - Fundo escuro demais é clareado para o texto continuar legível.
 */

export const PADRAO_MENU = "#2E3A48";
export const PADRAO_FUNDO = "#D8E4EF";

export const CORES_MENU: [string, string][] = [
  ["Ardósia (Dohko IA)", PADRAO_MENU], ["Azul", "#0A5FD6"], ["Índigo", "#4338CA"], ["Roxo", "#8E2DE2"],
  ["Rosa", "#D1145A"], ["Vermelho", "#C9271E"], ["Laranja", "#C24E0A"], ["Verde", "#17803A"],
  ["Verde-água", "#0E7783"], ["Azul-marinho", "#14304D"], ["Grafite", "#3A3A3C"], ["Preto", "#1C1C1E"],
];

export const CORES_FUNDO: [string, string][] = [
  ["Azul claro (Dohko IA)", PADRAO_FUNDO], ["Azul céu", "#CDE4FF"], ["Lilás", "#E7DCFD"], ["Rosa", "#FDDDEA"],
  ["Pêssego", "#FFE2CC"], ["Amarelo", "#FFF2BF"], ["Verde", "#D3F4DC"], ["Água", "#CBF1EE"],
  ["Areia", "#EFE9DF"], ["Cinza", "#E6E8EC"], ["Branco gelo", "#F3F5F7"], ["Prata", "#D9DDE3"],
];

export type CorKey = "dk-cor-menu" | "dk-cor-fundo";

export const hex = (v: string | null | undefined): string | null => (/^#[0-9A-Fa-f]{6}$/.test(v ?? "") ? v!.toUpperCase() : null);

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (c: number[]) => "#" + c.map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();

/** Luminância relativa (WCAG). */
export function lum(h: string): number {
  const [r, g, b] = rgb(h).map((x) => {
    x /= 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Clareia um fundo escuro até ficar claro o bastante para o texto escuro (igual ao padrão). */
export function clareia(h: string): string {
  let c = rgb(h);
  for (let t = 0; lum(toHex(c)) < 0.62 && t < 20; t++) c = c.map((x) => Math.round(x + (255 - x) * 0.15));
  return toHex(c);
}

/** "claro" = texto escuro no menu; "vivo" = cor escolhida, texto branco; null = padrão ardósia. */
export function menuMode(menu: string): "claro" | "vivo" | null {
  if (lum(menu) > 0.4) return "claro";
  return menu === PADRAO_MENU ? null : "vivo";
}

const le = (k: CorKey) => {
  try { return localStorage.getItem(k); } catch { return null; }
};

export function readCores(): { menu: string; fundo: string } {
  return { menu: hex(le("dk-cor-menu")) ?? PADRAO_MENU, fundo: hex(le("dk-cor-fundo")) ?? PADRAO_FUNDO };
}

export function saveCor(k: CorKey, v: string | null): void {
  try {
    const h = hex(v);
    if (h) localStorage.setItem(k, h);
    else localStorage.removeItem(k);
  } catch { /* navegador sem localStorage: vale só nesta tela */ }
}

/** Aplica a escolha salva no <html>. Rode antes do primeiro desenho para não piscar a cor padrão. */
export function applyCores(root: HTMLElement = document.documentElement): { menu: string; fundo: string } {
  const c = readCores();
  root.style.setProperty("--dk-cor-menu", c.menu);
  root.style.setProperty("--nx-fundo", lum(c.fundo) < 0.62 ? clareia(c.fundo) : c.fundo);
  const mode = menuMode(c.menu);
  if (mode) root.dataset.dkMenu = mode;
  else delete root.dataset.dkMenu;
  return c;
}
