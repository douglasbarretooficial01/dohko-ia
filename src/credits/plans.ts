import type { Plan } from "./types.js";

/**
 * Tabela de preços da Dohko IA: 15% abaixo da Lovable em cada degrau, convertida pelo câmbio de referência.
 *
 *   preço Dohko (R$) = preço Lovable (US$) × (1 − 15%) × câmbio, arredondado PARA BAIXO até o ",90" mais próximo
 *
 * O arredondamento para baixo garante que o desconto real é sempre ≥ 15%.
 * Se o dólar subir, a diferença cresce; se cair muito, rode `npm run check:pricing` (avisa quando
 * algum degrau deixa de estar 15% abaixo) e atualize REFERENCE_RATE. Mudar a tabela não altera
 * assinaturas antigas no Stripe; vale para novas compras.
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

export const DISCOUNT = 0.15;
/** Câmbio de referência: PTAX de venda do Banco Central em 27/11/2026. */
export const REFERENCE_RATE = 5.543;
export const REFERENCE_RATE_DATE = "2026-11-27";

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
  const lines = [
    { tier: "pro" as const, prefix: "pro", label: "Pro", mult: 1, topupBRL: TOPUP_PRICE_BRL },
    { tier: "business" as const, prefix: "business", label: "Business", mult: LOVABLE_BUSINESS_MULTIPLIER, topupBRL: BUSINESS_TOPUP_PRICE_BRL },
  ];
  for (const line of lines) {
    for (const t of LOVABLE_PRO_USD) {
      const monthlyUSD = t.monthlyUSD * line.mult;
      const annualUSD = monthlyUSD * LOVABLE_ANNUAL_MONTHS;
      const base = { monthlyCredits: t.credits, topupPriceBRL: line.topupBRL, tierCredits: t.credits, tier: line.tier };
      plans[`${line.prefix}_${t.credits}`] = {
        ...base,
        id: `${line.prefix}_${t.credits}`,
        name: `${line.label} ${fmtCredits(t.credits)}`,
        priceBRL: dohkoPrice(monthlyUSD),
        interval: "month",
        referenceUSD: monthlyUSD,
      };
      plans[`${line.prefix}_${t.credits}_anual`] = {
        ...base,
        id: `${line.prefix}_${t.credits}_anual`,
        name: `${line.label} ${fmtCredits(t.credits)} anual`,
        priceBRL: dohkoPrice(annualUSD), // cobrado uma vez por ano; créditos liberados todo mês
        interval: "year",
        referenceUSD: annualUSD,
      };
    }
  }
  return plans;
}

export const PLANS: Record<string, Plan> = buildPlans();

/**
 * Valor de referência de 1 crédito: preço por crédito do plano de entrada (Pro 100 mensal).
 * É a base de conversão custo → créditos no motor (margem alvo em CONFIG).
 */
export const CREDIT_VALUE_BRL = round2(PLANS.pro_100.priceBRL / PLANS.pro_100.monthlyCredits);

export const isBusinessPlan = (planId: string | null | undefined) => !!planId && PLANS[planId]?.tier === "business";
