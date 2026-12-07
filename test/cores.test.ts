import { describe, expect, it } from "vitest";
import { CORES_FUNDO, CORES_MENU, PADRAO_FUNDO, PADRAO_MENU, clareia, hex, lum, menuMode } from "../web/src/ui/cores.js";

// Paleta "Cores" do padrão Dohko UI (menu e fundo escolhidos por pessoa).
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("paleta Cores", () => {
  it("tem as 12 cores de menu e as 12 de fundo do padrão, começando pelas da Dohko IA", () => {
    expect(CORES_MENU).toHaveLength(12);
    expect(CORES_FUNDO).toHaveLength(12);
    expect(CORES_MENU[0][1]).toBe(PADRAO_MENU);
    expect(CORES_FUNDO[0][1]).toBe(PADRAO_FUNDO);
    for (const [, c] of [...CORES_MENU, ...CORES_FUNDO]) expect(hex(c)).toBe(c);
  });

  it("todas as cores de menu prontas usam texto branco legível (AA)", () => {
    for (const [nome, c] of CORES_MENU) {
      expect(menuMode(c), nome).not.toBe("claro");
      expect(ratio(c, "#FFFFFF"), nome).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("o padrão não liga modo; cor viva liga 'vivo'; cor clara liga 'claro'", () => {
    expect(menuMode(PADRAO_MENU)).toBeNull();
    expect(menuMode("#0A5FD6")).toBe("vivo");
    expect(menuMode("#F3F5F7")).toBe("claro");
  });

  it("fundo escuro escolhido no '+' é clareado", () => {
    const c = clareia("#202020");
    expect(lum(c)).toBeGreaterThanOrEqual(0.62);
    expect(clareia(PADRAO_FUNDO)).toBe(PADRAO_FUNDO);
  });

  it("só aceita #RRGGBB", () => {
    expect(hex("#abcdef")).toBe("#ABCDEF");
    expect(hex("red")).toBeNull();
    expect(hex("url(x)")).toBeNull();
    expect(hex(null)).toBeNull();
  });
});
