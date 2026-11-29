import { REFERENCE_RATE, REFERENCE_RATE_DATE } from "./credits/plans.js";

/** Um item do checklist de configuração. Nunca contém o valor de uma chave. */
export interface StatusItem {
  key: string;
  label: string;
  ok: boolean;
  /** Item necessário para vender (false = opcional). */
  required: boolean;
  detail: string;
  howTo?: string;
}

export interface StatusInput {
  nodeEnv: string;
  appUrl: string;
  providerName: string;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  resendApiKey: string;
  mailFrom: string;
  ssoProviders: string[];
  adminEmails: string[];
}

export function buildConfigStatus(i: StatusInput): StatusItem[] {
  const stripeMode = i.stripeSecretKey.startsWith("sk_live_") ? "produção" : i.stripeSecretKey.startsWith("sk_test_") ? "teste" : null;
  const https = i.appUrl.startsWith("https://");
  const local = /localhost|127\.0\.0\.1/.test(i.appUrl);
  return [
    {
      key: "ai",
      label: "IA de verdade (Claude ou OpenRouter)",
      ok: i.providerName === "openrouter" || i.providerName === "anthropic",
      required: true,
      detail:
        i.providerName === "openrouter"
          ? "Respostas vêm dos modelos reais (Claude, GPT e Gemini, pelo OpenRouter)."
          : i.providerName === "anthropic"
            ? "Respostas vêm do Claude, direto da Anthropic."
            : "Modo simulado: respostas e apps de exemplo, sem custo.",
      howTo: "Crie uma chave em console.anthropic.com (Claude) ou openrouter.ai/keys e rode: sh scripts/configurar.sh",
    },
    {
      key: "stripe",
      label: "Pagamentos (Stripe)",
      ok: !!stripeMode,
      required: true,
      detail: stripeMode ? `Chave de ${stripeMode} configurada.` : "Sem chave: o botão Assinar avisa que os pagamentos não estão configurados.",
      howTo: "Pegue a chave em dashboard.stripe.com/apikeys e rode: sh scripts/configurar.sh",
    },
    {
      key: "stripe_webhook",
      label: "Confirmação de pagamento (webhook do Stripe)",
      ok: i.stripeWebhookSecret.startsWith("whsec_"),
      required: true,
      detail: i.stripeWebhookSecret.startsWith("whsec_")
        ? "Créditos entram sozinhos quando o Stripe confirma o pagamento."
        : "Sem o segredo do webhook, o pagamento é aceito mas os créditos não entram.",
      howTo: local
        ? "No Mac: stripe listen --forward-to localhost:3000/webhooks/stripe e cole o whsec_ no configurador."
        : `No painel do Stripe, crie um endpoint ${i.appUrl.replace(/\/$/, "")}/webhooks/stripe com os eventos invoice.paid, checkout.session.completed e customer.subscription.deleted.`,
    },
    {
      key: "email",
      label: "E-mail (recuperação de senha)",
      ok: !!i.resendApiKey,
      required: false,
      detail: i.resendApiKey ? `Enviando como ${i.mailFrom}.` : "Sem provedor: o link de redefinição aparece no log da API.",
      howTo: "Crie uma chave em resend.com/api-keys, verifique o domínio de envio e rode: sh scripts/configurar.sh",
    },
    {
      key: "sso",
      label: "Login corporativo (Business)",
      ok: i.ssoProviders.length > 0,
      required: false,
      detail: i.ssoProviders.length ? `Ligado: ${i.ssoProviders.join(" e ")}.` : "Sem credenciais: os botões do Google e da Microsoft não aparecem.",
      howTo: "Siga a seção 'Login corporativo' do README e rode: sh scripts/configurar.sh",
    },
    {
      key: "https",
      label: "Endereço público com HTTPS",
      ok: https,
      required: i.nodeEnv === "production",
      detail: https ? `No ar em ${i.appUrl}.` : local ? "Rodando só nesta máquina (localhost)." : `APP_URL sem HTTPS: ${i.appUrl}`,
      howTo: "Na VPS, rode scripts/instalar-vps.sh com o seu domínio: o HTTPS é automático.",
    },
    {
      key: "admins",
      label: "Administradores do painel",
      ok: i.adminEmails.length > 0,
      required: false,
      detail: i.adminEmails.length ? `${i.adminEmails.length} e-mail(s) com acesso.` : "Ninguém configurado.",
      howTo: "Coloque seu e-mail em ADMIN_EMAILS no .env.",
    },
    {
      key: "pricing",
      label: "Tabela de preços",
      ok: true,
      required: false,
      detail: `15% abaixo da Lovable no câmbio de referência R$ ${REFERENCE_RATE} (${REFERENCE_RATE_DATE}).`,
      howTo: "Confira no câmbio de hoje com: npm run check:pricing",
    },
  ];
}
