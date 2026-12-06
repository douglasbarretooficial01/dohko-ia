import { describe, expect, it } from "vitest";
import { AI_FAMILIES, BRAND, familyOf, FORBIDDEN_BRANDS } from "../src/llm/branding.js";
import { ASPECT_RATIOS, DEFAULT_IMAGE_MODELS, ImageCatalog, imageReply, NO_IMAGE_PROVIDER_REPLY } from "../src/llm/images.js";
import { DEFAULT_MODELS, ModelCatalog, resolveTierDefaults, TIER_DEFAULT } from "../src/llm/models.js";
import { MockProvider } from "../src/llm/provider.js";
import { BUILDER_SYSTEM, CHAT_SYSTEM } from "../src/llm/prompts.js";

/** Tudo que vai para o cliente, sem os IDs internos (que ficam só no banco e nas chamadas). */
/** Catálogo só com a Anthropic, como em produção (CHAT_VENDORS=anthropic). */
const ANTHROPIC_MODELS = DEFAULT_MODELS.filter((m) => m.providerModel.startsWith("anthropic/"));
const ANTHROPIC_TIER_DEFAULT = resolveTierDefaults(ANTHROPIC_MODELS, TIER_DEFAULT);

const visible = (x: unknown) => JSON.stringify(x, (k, v) => (k === "id" ? undefined : v));

describe("marca única Dohko IA Online", () => {
  it("catálogo de texto mostra só nomes Dohko, únicos e sem fornecedor", () => {
    for (const c of [new ModelCatalog(DEFAULT_MODELS), new ModelCatalog(ANTHROPIC_MODELS, ANTHROPIC_TIER_DEFAULT)]) {
      const list = c.list();
      expect(visible(list)).not.toMatch(FORBIDDEN_BRANDS);
      expect(list.every((m) => m.vendor === BRAND && m.label.startsWith("Dohko "))).toBe(true);
      expect(new Set(list.map((m) => m.label)).size).toBe(list.length);
      // o selo da resposta usa model.label: também precisa ser Dohko
      expect(c.get(list[0].id)!.label).not.toMatch(FORBIDDEN_BRANDS);
    }
  });

  it("catálogo de imagens mostra só nomes Dohko", () => {
    const c = new ImageCatalog();
    expect(visible(c.list())).not.toMatch(FORBIDDEN_BRANDS);
    expect(c.list().every((m) => m.vendor === BRAND)).toBe(true);
    expect(c.list().length).toBe(DEFAULT_IMAGE_MODELS.length);
    for (const m of c.models) expect(imageReply("um gato", m, ASPECT_RATIOS[0], false)).not.toMatch(FORBIDDEN_BRANDS);
    expect(NO_IMAGE_PROVIDER_REPLY).not.toMatch(FORBIDDEN_BRANDS);
  });

  it("modelo novo vindo do .env (DOHKO_MODELS) ganha nome genérico Dohko", () => {
    const c = new ModelCatalog(
      [
        ...DEFAULT_MODELS,
        { id: "llama-x", label: "Llama X", vendor: "Meta", description: "Llama da Meta", tier: "fast", providerModel: "meta/llama-x", price: { in: 1, out: 1 } },
        { id: "mistral-y", label: "Mistral Y", vendor: "Mistral", description: "Bom e barato", tier: "fast", providerModel: "mistral/y", price: { in: 1, out: 1 } },
      ],
    );
    const added = c.list().filter((m) => m.id === "llama-x" || m.id === "mistral-y");
    expect(added.map((m) => m.label)).toEqual(["Dohko Rápido", "Dohko Rápido 2"]);
    expect(visible(added)).not.toMatch(FORBIDDEN_BRANDS);
    expect(c.get("llama-x")!.providerModel).toBe("meta/llama-x"); // o provedor continua recebendo o ID certo
  });

  it("famílias: Anthropic é Dohko Ágil e Gemini é Dohko Genie", () => {
    expect(familyOf("anthropic/claude-haiku-5.5")).toBe("agil");
    expect(familyOf("google/gemini-3.1-flash-image")).toBe("genie");
    expect(familyOf("openai/gpt-6-luna")).toBeUndefined();

    const chat = new ModelCatalog(ANTHROPIC_MODELS, ANTHROPIC_TIER_DEFAULT).list();
    expect(chat.every((m) => m.label.startsWith("Dohko Ágil") && m.family === "agil")).toBe(true);
    expect(chat.find((m) => m.id === "claude-haiku")!.label).toBe("Dohko Ágil");

    const genie = new ImageCatalog(DEFAULT_IMAGE_MODELS.filter((m) => m.providerModel.startsWith("google/"))).list();
    expect(genie.length).toBeGreaterThan(0);
    expect(genie.every((m) => m.label.startsWith("Dohko Genie") && m.family === "genie")).toBe(true);
    expect(genie.find((m) => m.id === "nano-banana")!.label).toBe("Dohko Genie");
    expect(visible(AI_FAMILIES).replace(/"vendors":\[[^\]]*\]/g, "")).not.toMatch(FORBIDDEN_BRANDS);
  });

  it("modelo novo da Anthropic ou do Gemini ganha o nome da família", () => {
    const c = new ModelCatalog([
      ...ANTHROPIC_MODELS,
      { id: "claude-novo", label: "Claude Novo", vendor: "Anthropic", description: "Claude novo", tier: "deep", providerModel: "anthropic/claude-novo", price: { in: 1, out: 1 } },
    ], ANTHROPIC_TIER_DEFAULT);
    const novo = c.list().find((m) => m.id === "claude-novo")!;
    expect(novo.label).toBe("Dohko Ágil 2");
    expect(visible(novo)).not.toMatch(FORBIDDEN_BRANDS);

    const img = new ImageCatalog([
      { id: "gemini-video", label: "Veo", vendor: "Google", description: "Gemini vídeo", providerModel: "google/veo-x", estUSD: 0.1, edits: false },
    ]).list()[0];
    expect(img.label).toBe("Dohko Genie");
    expect(visible(img)).not.toMatch(FORBIDDEN_BRANDS);
  });

  it("os prompts mandam a IA se apresentar como Dohko IA Online", () => {
    expect(CHAT_SYSTEM).toContain("Dohko IA Online");
    expect(BUILDER_SYSTEM(null)).toContain("Dohko IA Online");
  });

  it("modo simulado não cita fornecedores", async () => {
    const p = new MockProvider();
    let text = "";
    await p.stream({ model: "anthropic/claude-haiku-5.5", messages: [{ role: "user", content: "oi" }], maxTokens: 100 }, (d) => (text += d));
    expect(text).not.toMatch(FORBIDDEN_BRANDS);
  });
});
