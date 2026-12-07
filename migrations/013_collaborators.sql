-- Colaboradores da Dohko cadastrados pelo superadmin (ADMIN_EMAILS) pelo próprio painel.
-- platform_role: 'admin' também vê o Painel da Dohko; 'collaborator' só usa a Dohko no workspace de quem cadastrou.
-- disabled_at: acesso desativado (não entra, sessões abertas param de valer na hora).
alter table users add column platform_role text check (platform_role in ('admin','collaborator'));
alter table users add column disabled_at timestamptz;
create index users_platform_role on users (platform_role) where platform_role is not null;
