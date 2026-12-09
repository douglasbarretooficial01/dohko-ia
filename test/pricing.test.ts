import { describe, expect, it } from "vitest";
import { CONFIG } from "../src/credits/config.js";
import { ANNUAL_MONTHS, CREDIT_VALUE_BRL, isBusinessPlan, PLAN_TABLE, PLANS, SELLABLE_PLANS } from "../src/credits/plans.js";

/** Custo de IA que 1 crédito cobre (o motor converte custo → créditos com a margem alvo sobre o valor do crédito). */
const AI_COST_PER_CREDIT = CREDIT_VALUE_BRL * (1 - CONFIG.targetGrossMargin);
const perCredit = (tier: string) => PLANS[tier].priceBRL / PLANS[tier].monthlyCredits;

describe("tabela de planos: Basic, Pro, Business e Enterprise (decisão do dono, 09/12/2026)", () => {
  it("preços e créditos combinados", () => {
    expect(PLAN_TABLE.map((p) => [p.tier, p.priceBRL, p.credits])).toEqual([
      ["basic", 49, 50],
      ["pro", 99, 110],
      ["business", 199, 240],
      ["enterprise", 249, 320],
    ]);
  });

  it("o R$ por crédito cai a cada plano, no plano e na recarga", () => {
    for (let i = 1; i < PLAN_TABLE.length; i++) {
      const [prev, cur] = [PLAN_TABLE[i - 1], PLAN_TABLE[i]];
      expect(cur.priceBRL / cur.credits).toBeLessThan(prev.priceBRL / prev.credits);
      expect(cur.priceBRL).toBeGreaterThan(prev.priceBRL);
      expect(cur.topupBRL).toBeLessThan(prev.topupBRL);
    }
  });

  it("recarga nunca sai mais barata que o crédito do próprio plano", () => {
    for (const p of PLAN_TABLE) expect(p.topupBRL).toBeGreaterThan(p.priceBRL / p.credits);
  });

  it("margem sobre a IA: mensal nunca abaixo de 55%, anual (2 meses grátis) nunca abaixo de 45%", () => {
    for (const p of SELLABLE_PLANS()) {
      const monthly = p.interval === "year" ? p.priceBRL / 12 : p.priceBRL;
      const margin = 1 - AI_COST_PER_CREDIT / (monthly / p.monthlyCredits);
      expect(margin, p.id).toBeGreaterThanOrEqual(0.45);
      if (p.interval === "month") expect(margin, p.id).toBeGreaterThanOrEqual(0.55);
    }
  });

  it("anual = 10× o mensal, créditos mensais iguais", () => {
    for (const p of PLAN_TABLE) {
      expect(PLANS[`${p.tier}_anual`]).toMatchObject({ interval: "year", priceBRL: p.priceBRL * ANNUAL_MONTHS, monthlyCredits: p.credits });
    }
  });

  it("vende só os 8 planos novos; os degraus antigos continuam existindo, ocultos", () => {
    expect(SELLABLE_PLANS().map((p) => p.id).sort()).toEqual(
      ["basic", "basic_anual", "business", "business_anual", "enterprise", "enterprise_anual", "pro", "pro_anual"],
    );
    expect(PLANS.business_10000).toMatchObject({ legacy: true, tier: "business" });
    expect(PLANS.pro_100.legacy).toBe(true);
  });

  it("valor do crédito = R$/crédito do Basic", () => {
    expect(CREDIT_VALUE_BRL).toBe(0.98);
    expect(CONFIG.creditValueBRL).toBe(CREDIT_VALUE_BRL);
    expect(perCredit("enterprise")).toBeLessThan(perCredit("basic"));
  });

  it("recursos Business no Business e no Enterprise (e nos antigos Business)", () => {
    expect(isBusinessPlan("business")).toBe(true);
    expect(isBusinessPlan("enterprise_anual")).toBe(true);
    expect(isBusinessPlan("business_100")).toBe(true);
    expect(isBusinessPlan("pro")).toBe(false);
    expect(isBusinessPlan("basic")).toBe(false);
    expect(isBusinessPlan("free")).toBe(false);
  });
});
