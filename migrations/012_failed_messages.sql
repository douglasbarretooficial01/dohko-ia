-- Resposta que falhou (modelo fora do ar, cancelada, erro interno): a pergunta continua no histórico
-- e no lugar da resposta fica um aviso marcado como failed. Avisos não voltam para o modelo.
alter table messages add column failed boolean not null default false;
