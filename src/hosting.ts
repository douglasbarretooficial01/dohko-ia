import { CONFIG } from "./credits/config.js";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Hospedagem paga por app (R$ CONFIG.hostingMonthlyBRL por mês, assinatura do Stripe por app).
 * O app fica no ar até o fim do período pago, com CONFIG.hostingGraceDays de tolerância.
 * Com preço 0, publicar não exige pagamento (hospedagem grátis).
 */
export function hostingActive(row: { hosting_paid_until?: Date | string | null }, now = new Date()) {
  if (CONFIG.hostingMonthlyBRL <= 0) return true;
  if (!row.hosting_paid_until) return false;
  return new Date(row.hosting_paid_until).getTime() + CONFIG.hostingGraceDays * DAY > now.getTime();
}
