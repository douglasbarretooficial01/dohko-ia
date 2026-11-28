-- Plano Business: limites por pessoa, auditoria e login corporativo

alter table memberships add column monthly_credit_limit numeric(12,2);   -- null = sem limite
alter table action_usage add column user_id text references users(id) on delete set null;
create index action_usage_user_month on action_usage (workspace_id, user_id, created_at);

create table audit_log (
  id            bigserial primary key,
  workspace_id  text not null references workspaces(id) on delete cascade,
  actor_user_id text references users(id) on delete set null,   -- null = sistema (ex.: webhook do Stripe)
  action        text not null,                                  -- ex.: member.remove, plan.change
  target        text,
  meta          jsonb,
  created_at    timestamptz not null default now()
);
create index audit_log_ws on audit_log (workspace_id, created_at desc);

-- login corporativo (OIDC: Google Workspace / Microsoft 365)
alter table users
  add column sso_provider text,
  add column sso_subject  text,
  add column sso_domain   text;   -- domínio comprovado pelo último login corporativo
create unique index users_sso on users (sso_provider, sso_subject) where sso_subject is not null;

create table workspace_sso (
  workspace_id text primary key references workspaces(id) on delete cascade,
  domain       text not null unique,
  provider     text not null check (provider in ('google','microsoft')),
  auto_join    boolean not null default true,    -- quem entrar com o e-mail do domínio vira membro
  required     boolean not null default false,   -- e-mails do domínio só entram pelo login corporativo
  created_at   timestamptz not null default now()
);
