-- PDF escaneado (sem texto) no chat: as páginas viram imagens JPEG enviadas ao modelo.
-- O anexo fica com kind 'image'; data guarda a primeira página (miniatura e referência) e pages todas as páginas.
alter table attachments add column pages bytea[];
