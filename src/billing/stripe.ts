import Stripe from "stripe";
import type pg from "pg";
import { CONFIG, PLANS } from "../credits/config.js";
import type { CreditEngine } from "../credits/engine.js";
import { audit } from "../audit.js";
import { randomUUID } from "node:crypto";
import { slugify } from "../uploads.js";

const bad = (msg: string) => Object.assign(new Error(msg), { statusCode: 400 });

export interface BillingDeps {
  stripe: Stripe;
  pool: pg.Pool;
  engine: CreditEngine;
  prices: Record<string, string>; // planId → Stripe price id
  appUrl: string;
}

async function ensureCustomer({ stripe, pool }: BillingDeps, workspaceId: string) {
  const r = await pool.query("select name, stripe_customer_id from workspaces where id = $1", [workspaceId]);
  if (!r.rowCount) throw bad(`WORKSPACE_NAO_ENCONTRADO: ${workspaceId}`);
  if (r.rows[0].stripe_customer_id) return r.rows[0].stripe_customer_id as string;
  const c = await stripe.customers.create({ name: r.rows[0].name, metadata: { workspace_id: workspaceId } });
  await pool.query("update workspaces set stripe_customer_id = $2 where id = $1", [workspaceId, c.id]);
  return c.id;
}

/** Checkout de assinatura de um plano. */
/** Preço recorrente montado na hora a partir da tabela (não exige criar preços no painel do Stripe). */
function recurringPrice(planId: string) {
  const plan = PLANS[planId];
  return {
    currency: "brl" as const,
    unit_amount: Math.round(plan.priceBRL * 100),
    recurring: { interval: plan.interval },
  };
}

export async function createPlanCheckout(d: BillingDeps, workspaceId: string, planId: string) {
  const plan = PLANS[planId];
  if (!plan || plan.priceBRL <= 0 || plan.legacy) throw bad(`PLANO_INEXISTENTE: ${planId}`);
  const ws = await d.pool.query("select stripe_subscription_id from workspaces where id = $1", [workspaceId]);
  if (ws.rows[0]?.stripe_subscription_id) throw bad("JA_TEM_ASSINATURA_TROQUE_O_PLANO"); // evita duas assinaturas cobrando juntas
  const customer = await ensureCustomer(d, workspaceId);
  const meta = { workspace_id: workspaceId, plan_id: planId };
  const lineItem = d.prices[planId]
    ? { price: d.prices[planId], quantity: 1 }
    : { quantity: 1, price_data: { ...recurringPrice(planId), product_data: { name: `Dohko IA ${plan.name}` } } };
  const s = await d.stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    line_items: [lineItem],
    subscription_data: { metadata: meta },
    metadata: meta,
    success_url: `${d.appUrl}/?pagamento=sucesso`,
    cancel_url: `${d.appUrl}/?pagamento=cancelado`,
  });
  return s.url;
}

export const PLAN_PRODUCT_ID = "dohko_ia_plano";

/** Produto fixo dos planos (criado na primeira troca; reativado se alguém o arquivar no painel). */
async function ensurePlanProduct(stripe: Stripe): Promise<string> {
  try {
    const p = await stripe.products.retrieve(PLAN_PRODUCT_ID);
    if (!p.active) await stripe.products.update(PLAN_PRODUCT_ID, { active: true });
  } catch (e) {
    if ((e as { code?: string }).code !== "resource_missing") throw e;
    await stripe.products.create({ id: PLAN_PRODUCT_ID, name: "Dohko IA: plano" });
  }
  return PLAN_PRODUCT_ID;
}

/** Troca de plano de quem já assina: atualiza a assinatura com cobrança proporcional imediata. */
export async function changePlan(d: BillingDeps, workspaceId: string, planId: string) {
  const plan = PLANS[planId];
  if (!plan || plan.priceBRL <= 0 || plan.legacy) throw bad(`PLANO_INEXISTENTE: ${planId}`);
  const ws = await d.pool.query("select stripe_subscription_id, plan_id from workspaces where id = $1", [workspaceId]);
  const subId = ws.rows[0]?.stripe_subscription_id;
  if (!subId) throw bad("SEM_ASSINATURA");
  if (ws.rows[0].plan_id === planId) throw bad("JA_E_O_PLANO_ATUAL");
  const sub = await d.stripe.subscriptions.retrieve(subId);
  const item = sub.items.data[0];
  // O produto criado no checkout (product_data) nasce arquivado no Stripe e não aceita preço novo,
  // então a troca usa um produto fixo e ativo da Dohko.
  const product = await ensurePlanProduct(d.stripe);
  await d.stripe.subscriptions.update(subId, {
    items: [d.prices[planId] ? { id: item.id, price: d.prices[planId] } : { id: item.id, price_data: { ...recurringPrice(planId), product } }],
    proration_behavior: "always_invoice",
    metadata: { workspace_id: workspaceId, plan_id: planId },
  });
  // os créditos do novo plano entram quando o Stripe confirmar o pagamento (invoice.paid)
  return { planId };
}

/** Portal do Stripe: cartão, faturas e cancelamento. */
export async function createPortal(d: BillingDeps, workspaceId: string) {
  const customer = await ensureCustomer(d, workspaceId);
  const s = await d.stripe.billingPortal.sessions.create({ customer, return_url: `${d.appUrl}/` });
  return s.url;
}

/** Checkout de recarga avulsa (preço em R$ por crédito, conforme o plano atual). */
export async function createTopupCheckout(d: BillingDeps, workspaceId: string, credits: number) {
  const r = await d.pool.query("select plan_id from workspaces where id = $1", [workspaceId]);
  const plan = PLANS[r.rows[0]?.plan_id];
  if (!plan?.topupPriceBRL) throw bad("PLANO_SEM_RECARGA");
  if (!Number.isInteger(credits) || credits < 50 || credits > 1000) throw bad("RECARGA_ENTRE_50_E_1000");
  const customer = await ensureCustomer(d, workspaceId);
  const s = await d.stripe.checkout.sessions.create({
    mode: "payment",
    customer,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "brl",
          unit_amount: Math.round(credits * plan.topupPriceBRL * 100),
          product_data: { name: `Recarga Dohko — ${credits} créditos` },
        },
      },
    ],
    metadata: { workspace_id: workspaceId, kind: "topup", credits: String(credits) },
    success_url: `${d.appUrl}/?pagamento=sucesso`,
    cancel_url: `${d.appUrl}/?pagamento=cancelado`,
  });
  return s.url;
}

/**
 * Checkout da hospedagem de um app (assinatura mensal própria, separada da assinatura do plano).
 * Quando o Stripe confirmar o pagamento (invoice.paid), o app é publicado e fica no ar até o fim do período.
 */
export async function createHostingCheckout(d: BillingDeps, workspaceId: string, conversationId: string, title: string) {
  if (CONFIG.hostingMonthlyBRL <= 0) throw bad("HOSPEDAGEM_GRATIS");
  const c = await d.pool.query("select hosting_subscription_id, hosting_canceled from conversations where id = $1 and workspace_id = $2", [conversationId, workspaceId]);
  if (!c.rowCount) throw Object.assign(new Error("CONVERSA_NAO_ENCONTRADA"), { statusCode: 404 });
  if (c.rows[0].hosting_subscription_id && !c.rows[0].hosting_canceled) throw bad("HOSPEDAGEM_JA_CONTRATADA"); // evita duas assinaturas para o mesmo app
  const customer = await ensureCustomer(d, workspaceId);
  const meta = { kind: "hosting", workspace_id: workspaceId, conversation_id: conversationId };
  const s = await d.stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "brl",
          unit_amount: Math.round(CONFIG.hostingMonthlyBRL * 100),
          recurring: { interval: "month" },
          product_data: { name: `Hospedagem Dohko: ${title.slice(0, 80)}` },
        },
      },
    ],
    subscription_data: { metadata: meta },
    metadata: meta,
    success_url: `${d.appUrl}/c/${conversationId}?pagamento=hospedagem`,
    cancel_url: `${d.appUrl}/c/${conversationId}?pagamento=cancelado`,
  });
  return s.url;
}

/** Cancela a hospedagem no fim do período já pago (o app continua no ar até lá). */
export async function cancelHosting(d: BillingDeps, subscriptionId: string) {
  await d.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
}

function subscriptionIdOf(invoice: Stripe.Invoice): string | null {
  const parent = (invoice as any).parent?.subscription_details?.subscription;
  const legacy = (invoice as any).subscription;
  const v = parent ?? legacy;
  return typeof v === "string" ? v : v?.id ?? null;
}

/** Trata um evento do Stripe já verificado. Idempotente (o motor deduplica por invoice/pagamento). */
export async function handleStripeEvent(d: BillingDeps, event: Stripe.Event) {
  switch (event.type) {
    // Assinatura paga (1ª cobrança e renovações) → créditos do ciclo
    case "invoice.paid": {
      const invoice = event.data.object as Stripe.Invoice;
      const subId = subscriptionIdOf(invoice);
      if (!subId) return { ignored: "invoice_sem_assinatura" };
      const sub = await d.stripe.subscriptions.retrieve(subId);
      if (sub.metadata?.kind === "hosting") return hostingPaid(d, sub.metadata, subId, invoice);
      const { workspace_id, plan_id } = sub.metadata;
      if (!workspace_id || !plan_id) return { ignored: "assinatura_sem_metadata" };
      const plan = PLANS[plan_id];
      if (!plan) return { ignored: "plano_desconhecido" };
      // Fatura proporcional de troca de plano: entra só a diferença de créditos (sem isso cada troca
      // somava o plano novo inteiro por cima do anterior). 1ª cobrança e renovações dão o plano inteiro.
      const isChange = (invoice as { billing_reason?: string }).billing_reason === "subscription_update";
      const before = isChange ? (await d.pool.query("select plan_id from workspaces where id = $1", [workspace_id])).rows[0]?.plan_id ?? null : null;
      if (plan.interval === "year") {
        // anual: libera o 1º mês agora e agenda os outros 11 (jobs.ts)
        const periodEnd = invoice.lines?.data?.[0]?.period?.end;
        await d.pool.query(
          `update workspaces set plan_id = $2, stripe_subscription_id = $3, next_plan_grant_at = now() + interval '1 month',
             plan_period_end = coalesce(to_timestamp($4), now() + interval '1 year') where id = $1`,
          [workspace_id, plan_id, subId, periodEnd ?? null],
        );
      } else {
        await d.pool.query("update workspaces set plan_id = $2, stripe_subscription_id = $3, next_plan_grant_at = null, plan_period_end = null where id = $1", [
          workspace_id,
          plan_id,
          subId,
        ]);
      }
      if (isChange) await d.engine.grantPlanChange(workspace_id, before, plan_id, invoice.id!);
      else await d.engine.grantPlanCycle(workspace_id, plan_id, invoice.id!);
      await audit(d.pool, workspace_id, null, "plan.paid", plan_id, { invoice: invoice.id, change: isChange ? before : undefined });
      return { granted: "plan", workspace_id, plan_id };
    }
    // Recarga avulsa paga
    case "checkout.session.completed": {
      const s = event.data.object as Stripe.Checkout.Session;
      if (s.metadata?.kind !== "topup" || s.payment_status !== "paid") return { ignored: "checkout_nao_topup" };
      const credits = Number(s.metadata.credits);
      await d.engine.grantTopup(s.metadata.workspace_id, credits, s.id);
      await audit(d.pool, s.metadata.workspace_id, null, "topup.paid", String(credits));
      return { granted: "topup", workspace_id: s.metadata.workspace_id, credits };
    }
    // Assinatura cancelada → volta ao grátis (créditos já concedidos seguem até vencer)
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      if (sub.metadata?.kind === "hosting") {
        // o app continua no ar até o fim do período pago (hosting_paid_until)
        await d.pool.query("update conversations set hosting_canceled = true where hosting_subscription_id = $1", [sub.id]);
        return { hostingCanceled: sub.id };
      }
      const ws = await d.pool.query("select id from workspaces where stripe_subscription_id = $1", [sub.id]);
      if (ws.rowCount) await audit(d.pool, ws.rows[0].id, null, "plan.cancel");
      await d.pool.query(
        "update workspaces set plan_id = 'free', stripe_subscription_id = null, next_plan_grant_at = null, plan_period_end = null where stripe_subscription_id = $1",
        [sub.id],
      );
      return { downgraded: sub.id };
    }
    default:
      return { ignored: event.type };
  }
}

/** Hospedagem paga: estende o período e publica o app (se ainda não estava publicado). Idempotente. */
async function hostingPaid(d: BillingDeps, meta: Record<string, string>, subId: string, invoice: Stripe.Invoice) {
  const { workspace_id, conversation_id } = meta;
  if (!workspace_id || !conversation_id) return { ignored: "hospedagem_sem_metadata" };
  const periodEnd = invoice.lines?.data?.[0]?.period?.end;
  const r = await d.pool.query(
    `update conversations set hosting_subscription_id = $3, hosting_canceled = false,
       hosting_paid_until = greatest(coalesce(hosting_paid_until, now()), coalesce(to_timestamp($4), now() + interval '1 month'))
     where id = $1 and workspace_id = $2 returning title, published_slug, artifact_html`,
    [conversation_id, workspace_id, subId, periodEnd ?? null],
  );
  if (!r.rowCount) return { ignored: "hospedagem_app_inexistente" };
  const c = r.rows[0];
  if (!c.published_slug && c.artifact_html) {
    const slug = `${slugify(c.title)}-${randomUUID().slice(0, 6)}`;
    await d.pool.query(
      "update conversations set published_slug = $2, published_html = artifact_html, published_version = artifact_version, published_at = now() where id = $1",
      [conversation_id, slug],
    );
  }
  await audit(d.pool, workspace_id, null, "hosting.paid", c.title, { invoice: invoice.id });
  return { hosting: conversation_id };
}
