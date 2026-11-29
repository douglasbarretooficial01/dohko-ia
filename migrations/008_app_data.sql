-- Dados dos apps criados no construtor (formulários, agendamentos, pedidos…)
-- env: 'test' = prévia dentro da Dohko; 'live' = app publicado em /p/:slug
create table app_records (
  id              text primary key,
  workspace_id    text not null references workspaces(id) on delete cascade,
  conversation_id text not null references conversations(id) on delete cascade,
  env             text not null check (env in ('test', 'live')),
  collection      text not null,
  data            jsonb not null,
  created_at      timestamptz not null default now()
);
create index app_records_app on app_records (conversation_id, env, collection, created_at desc);
