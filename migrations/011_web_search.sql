-- Busca na web no chat: fontes consultadas pela resposta ([{ url, title }]), mostradas abaixo da mensagem.
alter table messages add column sources jsonb;
