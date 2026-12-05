-- Correção automática grátis: a prévia avisa que o app quebrou e a Dohko conserta sem cobrar créditos.
-- Uma tentativa por versão, e nunca em cima de uma versão que já veio de uma correção automática (evita laço).
alter table conversations add column autofix_attempted_version int;
alter table conversations add column autofix_made_version int;
