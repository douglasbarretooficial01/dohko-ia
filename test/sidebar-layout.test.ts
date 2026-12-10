import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Regressão: em tela de notebook a lista de conversas encolhia até ~100px e o histórico
// ficava escondido embaixo dos especialistas. A lista precisa ter altura mínima própria
// e a barra lateral rola quando a tela é baixa.
const css = readFileSync(new URL("../web/src/styles.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`));
  return m?.[1] ?? "";
};

describe("barra lateral: histórico de conversas sempre visível", () => {
  it("a lista de conversas tem altura mínima e rola sozinha", () => {
    const list = rule(".conv-list");
    expect(list).toMatch(/min-height:\s*min\(\s*\d{3}px/);
    expect(list).toMatch(/overflow-y:\s*auto/);
  });

  it("a barra lateral rola em tela baixa e os outros blocos não espremem", () => {
    expect(rule(".sidebar")).toMatch(/overflow-y:\s*auto/);
    expect(rule(".sidebar > :not(.conv-list)")).toMatch(/flex-shrink:\s*0/);
  });
});
