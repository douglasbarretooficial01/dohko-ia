import { describe, expect, it } from "vitest";
import { detectInstallTarget, INSTALL_GUIDES } from "../web/src/install/platform.js";

// Passo a passo de "Instalar Dohko IA": cada sistema e navegador recebe as instruções certas.
const UA = {
  winEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
  winChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  macEdge: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  winFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
};

describe("instalar a Dohko IA: sistema e navegador", () => {
  it.each([
    ["winEdge", "windows-edge"],
    ["winChrome", "windows-chrome"],
    ["macSafari", "mac-safari"],
    ["macChrome", "mac-chrome"],
    ["macEdge", "mac-edge"],
    ["iphone", "iphone"],
    ["android", "android"],
    ["winFirefox", "firefox"],
  ] as const)("%s → %s", (ua, target) => {
    expect(detectInstallTarget({ userAgent: UA[ua] })).toBe(target);
  });

  it("iPad que se apresenta como Mac (com toque) recebe o passo a passo do iPad", () => {
    expect(detectInstallTarget({ userAgent: UA.macSafari, maxTouchPoints: 5 })).toBe("iphone");
  });

  it("Safari no Mac ensina Adicionar ao Dock", () => {
    expect(INSTALL_GUIDES["mac-safari"].steps.join(" ")).toContain("Adicionar ao Dock");
  });
});
