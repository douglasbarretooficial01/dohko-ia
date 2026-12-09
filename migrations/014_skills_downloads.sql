-- Habilidades (skills): instruções reutilizáveis que a pessoa liga por conversa, no chat e no construtor.
-- As prontas da Dohko ficam no código (src/skills.ts, IDs "dohko:…"); aqui só as criadas pela empresa.
create table skills (
  id            text primary key,
  workspace_id  text not null references workspaces(id) on delete cascade,
  created_by    text not null references users(id) on delete cascade,
  name          text not null,
  emoji         text not null default '✨',
  description   text not null default '',
  instructions  text not null,
  applies_to    text not null default 'both' check (applies_to in ('chat','build','both')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index skills_ws on skills (workspace_id, updated_at desc);

-- habilidades ligadas em cada conversa (prontas e da empresa)
alter table conversations add column skill_ids text[] not null default '{}';

-- Download pago do código do app: cobra uma vez por versão; baixar de novo a mesma versão não cobra.
create table app_downloads (
  conversation_id text not null references conversations(id) on delete cascade,
  version         int not null,
  workspace_id    text not null references workspaces(id) on delete cascade,
  user_id         text not null references users(id) on delete cascade,
  credits         numeric(12,2) not null,
  created_at      timestamptz not null default now(),
  primary key (conversation_id, version)
);
