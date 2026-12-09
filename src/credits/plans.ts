import type { Plan, PlanTier } from "./types.js";

/**
 * Tabela de planos da Dohko IA (decisão do dono, 09/12/2026): quatro planos de preço fixo, e o
 * crédito fica mais barato a cada plano. O valor de 1 crédito (base custo → créditos no motor) é o
 * R$/crédito do Basic; nos planos maiores a margem sobre a IA cai, mas nunca abaixo de 55%.
 * Anual = 10× o mensal (2 meses grátis), cobrado uma vez por ano, créditos liberados todo mês.
 * Recarga avulsa = R$/crédito do próprio plano + ~15%. Mudar a tabela não altera assinaturas antigas
 * no Stripe; vale para novas compras e trocas.
 */
export const PLAN_TABLE: { tier: Exclude<PlanTier, "free">; name: string; priceBRL: number; credits: number; topupBRL: number }[] = [
  { tier: "basic", name: "Basic", priceBRL: 49, credits: 50, topupBRL: 1.13 },
  { tier: "pro", name: "Pro", priceBRL: 99, credits: 110, topupBRL: 1.04 },
  { tier: "business", name: "Business", priceBRL: 199, credits: 240, topupBRL: 0.95 },
  { tier: "enterprise", name: "Enterprise", priceBRL: 249, credits: 320, topupBRL: 0.89 },
];
/** Anual cobra 10 meses (2 meses grátis). */
export const ANNUAL_MONTHS = 10;
/** Linhas com os recursos Business (privacidade reforçada, limite por pessoa, auditoria, login corporativo). */
export const BUSINESS_TIERS: PlanTier[] = ["business", "enterprise"];

/*
 * Planos antigos (até 09/12/2026): degraus Pro/Business calculados 15% abaixo da Lovable.
 * Ficam ocultos (legacy) só para quem já está neles continuar funcionando; não são vendidos.
 */
/** Tabela pública da Lovable (plano Pro, mensal, US$), conferida em 28/11/2026 em docs.lovable.dev/introduction/messaging-limits. */
export const LOVABLE_PRO_USD: { credits: number; monthlyUSD: number }[] = [
  { credits: 100, monthlyUSD: 25 },
  { credits: 200, monthlyUSD: 50 },
  { credits: 400, monthlyUSD: 100 },
  { credits: 800, monthlyUSD: 200 },
  { credits: 1_200, monthlyUSD: 294 },
  { credits: 2_000, monthlyUSD: 480 },
  { credits: 3_000, monthlyUSD: 705 },
  { credits: 4_000, monthlyUSD: 920 },
  { credits: 5_000, monthlyUSD: 1_125 },
  { credits: 7_500, monthlyUSD: 1_688 },
  { credits: 10_000, monthlyUSD: 2_250 },
];
/** O Business da Lovable custa o dobro do Pro em cada degrau (ex.: 100 créditos = US$ 50). */
export const LOVABLE_BUSINESS_MULTIPLIER = 2;
/** A Lovable cobra no anual 10× o mensal (2 meses grátis). */
export const LOVABLE_ANNUAL_MONTHS = 10;
/** Recarga avulsa da Lovable: US$ 15 por 50 créditos no Pro e US$ 30 por 50 no Business. */
export const LOVABLE_TOPUP_USD_PER_CREDIT = 15 / 50;
export const LOVABLE_BUSINESS_TOPUP_USD_PER_CREDIT = 30 / 50;

const DISCOUNT = 0.15;
/** Câmbio usado nos planos antigos (PTAX de 27/11/2026). */
const REFERENCE_RATE = 5.543;

/** Maior valor terminado em ",90" que não passa de `brl` (ex.: 117,79 → 116,90; 117,95 → 117,90). */
export const floorTo90 = (brl: number) => Math.floor(Math.round((brl + 0.1) * 100) / 100) - 0.1;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function dohkoPrice(usd: number, rate = REFERENCE_RATE) {
  return round2(floorTo90(usd * (1 - DISCOUNT) * rate));
}

export const fmtCredits = (n: number) => n.toLocaleString("pt-BR");

/** Preço por crédito avulso (centavos para baixo). */
const topup = (usdPerCredit: number) => Math.floor(usdPerCredit * (1 - DISCOUNT) * REFERENCE_RATE * 100) / 100;
export const TOPUP_PRICE_BRL = topup(LOVABLE_TOPUP_USD_PER_CREDIT);
export const BUSINESS_TOPUP_PRICE_BRL = topup(LOVABLE_BUSINESS_TOPUP_USD_PER_CREDIT);

function buildPlans(): Record<string, Plan> {
  const plans: Record<string, Plan> = {
    free: { id: "free", name: "Grátis", priceBRL: 0, monthlyCredits: 0, topupPriceBRL: null, interval: "month", tierCredits: 0, tier: "free" },
  };
  for (const t of PLAN_TABLE) {
    const base = { monthlyCredits: t.credits, topupPriceBRL: t.topupBRL, tierCredits: t.credits, tier: t.tier };
    plans[t.tier] = { ...base, id: t.tier, name: t.name, priceBRL: t.priceBRL, interval: "month" };
    plans[`${t.tier}_anual`] = { ...base, id: `${t.tier}_anual`, name: `${t.name} anual`, priceBRL: t.priceBRL * ANNUAL_MONTHS, interval: "year" };
  }
  // planos antigos, ocultos
  const lines = [
    { tier: "pro" as const, prefix: "pro", label: "Pro", mult: 1, topupBRL: TOPUP_PRICE_BRL },
    { tier: "business" as const, prefix: "business", label: "Business", mult: LOVABLE_BUSINESS_MULTIPLIER, topupBRL: BUSINESS_TOPUP_PRICE_BRL },
  ];
  for (const line of lines) {
    for (const t of LOVABLE_PRO_USD) {
      const monthlyUSD = t.monthlyUSD * line.mult;
      const base = { monthlyCredits: t.credits, topupPriceBRL: line.topupBRL, tierCredits: t.credits, tier: line.tier, legacy: true };
      plans[`${line.prefix}_${t.credits}`] = { ...base, id: `${line.prefix}_${t.credits}`, name: `${line.label} ${fmtCredits(t.credits)}`, priceBRL: dohkoPrice(monthlyUSD), interval: "month" };
      plans[`${line.prefix}_${t.credits}_anual`] = { ...base, id: `${line.prefix}_${t.credits}_anual`, name: `${line.label} ${fmtCredits(t.credits)} anual`, priceBRL: dohkoPrice(monthlyUSD * LOVABLE_ANNUAL_MONTHS), interval: "year" };
    }
  }
  return plans;
}

export const PLANS: Record<string, Plan> = buildPlans();

/** Planos à venda (sem o grátis e sem os antigos). */
export const SELLABLE_PLANS = () => Object.values(PLANS).filter((p) => p.priceBRL > 0 && !p.legacy);

/** Valor de referência de 1 crédito: R$/crédito do Basic mensal (base de conversão custo → créditos no motor). */
export const CREDIT_VALUE_BRL = round2(PLANS.basic.priceBRL / PLANS.basic.monthlyCredits);

export const isBusinessPlan = (planId: string | null | undefined) => !!planId && BUSINESS_TIERS.includes(PLANS[planId]?.tier);
