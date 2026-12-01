-- Contas criadas pelo dono com senha provisória: a pessoa troca a senha no primeiro acesso
alter table users add column must_change_password boolean not null default false;
alter table users add column temp_password_expires_at timestamptz;
