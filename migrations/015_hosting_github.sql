-- Hospedagem paga por app (decisão do dono, 09/12/2026): R$ 59,00 por mês (HOSTING_PRICE_BRL), assinatura do Stripe por app.
-- O app fica no ar enquanto hosting_paid_until (fim do período pago) não passou; cancelar mantém até o fim do período.
alter table conversations
  add column hosting_subscription_id text unique,
  add column hosting_paid_until      timestamptz,
  add column hosting_canceled        boolean not null default false;

-- apps que já estavam publicados antes da cobrança ganham 30 dias para contratar a hospedagem
update conversations set hosting_paid_until = now() + interval '30 days', hosting_canceled = true where published_slug is not null;

-- Envio do código para o GitHub: cobra uma vez por versão (GITHUB_CREDITS), como o download.
create table app_github_exports (
  conversation_id text not null references conversations(id) on delete cascade,
  version         int not null,
  workspace_id    text not null references workspaces(id) on delete cascade,
  user_id         text not null references users(id) on delete cascade,
  credits         numeric(12,2) not null,
  repo            text not null,
  commit_url      text,
  created_at      timestamptz not null default now(),
  primary key (conversation_id, version)
);
