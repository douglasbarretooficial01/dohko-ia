import { describe, expect, it } from "vitest";
import { APP_TEMPLATES } from "../src/app-templates/index.js";
import { DOHKO_ACTION, DOHKO_PALETTE, contrastRatio, paletteCss } from "../src/app-templates/palette.js";
import { BUILDER_SYSTEM } from "../src/llm/prompts.js";

const HEX = /#[0-9a-fA-F]{3,8}\b/g;

describe("paleta Dohko UI", () => {
  it("todo texto tem contraste AA (4,5:1) no claro", () => {
    const p = DOHKO_PALETTE.light;
    for (const t of ["texto", "titulo", "muted"] as const) expect(contrastRatio(p[t], p.card)).toBeGreaterThanOrEqual(4.5);
    for (const t of ["texto", "muted"] as const) expect(contrastRatio(p[t], p.fundo)).toBeGreaterThanOrEqual(4.5);
    for (const s of ["ok", "aviso", "erro", "info"] as const) {
      expect(contrastRatio(p[`${s}-txt`], p[`${s}-bg`])).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(p["cor-txt"], p.cor)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p["cor-txt"], p.zap)).toBeGreaterThanOrEqual(4.5);
  });

  it("todo texto tem contraste AA no escuro", () => {
    const p = DOHKO_PALETTE.dark;
    for (const t of ["texto", "titulo", "muted"] as const) expect(contrastRatio(p[t], p.card)).toBeGreaterThanOrEqual(4.5);
    for (const t of ["ok-txt", "aviso-txt", "erro-txt", "info-txt"] as const) expect(contrastRatio(p[t], p.card)).toBeGreaterThanOrEqual(4.5);
  });

  it("claro e escuro têm os mesmos tokens", () => {
    expect(Object.keys(DOHKO_PALETTE.dark).sort()).toEqual(Object.keys(DOHKO_PALETTE.light).sort());
    expect(paletteCss()).toContain(':root[data-theme="dark"]');
  });

  it("o construtor recebe a paleta", () => {
    const sys = BUILDER_SYSTEM(null);
    expect(sys).toContain("paleta padrão Dohko UI");
    expect(sys).toContain(DOHKO_ACTION);
  });

  for (const t of APP_TEMPLATES) {
    it(`${t.name}: só usa cores da paleta e a cor do negócio tem contraste AA com o texto branco`, () => {
      const style = t.html.match(/<style>([\s\S]*?)<\/style>/)![1];
      // tira o bloco de tokens; o resto do CSS só pode usar var(--…)
      const rest = style.replace(paletteCss(), "");
      expect(rest.match(HEX) ?? []).toEqual([]);
      expect(rest).not.toMatch(/rgba?\(/);
      const cor = t.html.match(/cor:\s*"(#[0-9a-fA-F]{6})"/)![1];
      expect(contrastRatio(cor, DOHKO_PALETTE.light["cor-txt"])).toBeGreaterThanOrEqual(4.5);
    });
  }
});
