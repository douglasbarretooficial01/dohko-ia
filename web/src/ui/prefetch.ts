import { api, type Conversation } from "../api";

/**
 * Dohko UI · pré-carregamento de conversas.
 * Ao passar o mouse (ou tocar) num item da barra lateral, a conversa começa a ser buscada;
 * no clique, a tela já abre com os dados. O pedido pré-carregado é usado uma vez só e vale
 * 30 segundos, para nunca mostrar mensagens velhas.
 */
const TTL_MS = 30_000;
const pending = new Map<string, { at: number; promise: Promise<Conversation> }>();

export function prefetchConversation(id: string) {
  const hit = pending.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return;
  const promise = api.conversation(id);
  promise.catch(() => pending.delete(id));
  pending.set(id, { at: Date.now(), promise });
}

/** Usa o pré-carregado (se ainda fresco) ou busca agora. */
export function takeConversation(id: string): Promise<Conversation> {
  const hit = pending.get(id);
  pending.delete(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  return api.conversation(id);
}

export function forgetConversation(id?: string) {
  if (id) pending.delete(id);
  else pending.clear();
}
