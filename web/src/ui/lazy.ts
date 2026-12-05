import { lazy, type ComponentType } from "react";

/**
 * Dohko UI · componente carregado sob demanda que pode ser pré-carregado.
 * Telas pesadas e pouco usadas (painel, planos, equipe…) saem do pacote inicial, e o
 * `preload()` baixa o pedaço antes do clique (ao passar o mouse ou com o navegador ocioso),
 * para que abrir continue instantâneo.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithPreload<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  let promise: Promise<{ default: T }> | null = null;
  const load = () =>
    (promise ??= factory().catch((e) => {
      promise = null;
      // nova versão publicada enquanto a aba estava aberta: os pedaços antigos não existem mais.
      // Recarrega uma vez para pegar a versão nova (o sessionStorage evita ficar em loop).
      try {
        if (!sessionStorage.getItem("dohko:reloaded")) {
          sessionStorage.setItem("dohko:reloaded", "1");
          location.reload();
        }
      } catch {
        /* sem sessionStorage: só mostra o erro */
      }
      throw e;
    }));
  return Object.assign(lazy(load), { preload: load });
}

// carregou bem: libera um novo recarregamento automático numa próxima publicação
if (typeof window !== "undefined") window.addEventListener("load", () => setTimeout(() => { try { sessionStorage.removeItem("dohko:reloaded"); } catch { /* sem storage */ } }, 10_000));

/** Roda quando o navegador estiver ocioso (com fallback para Safari). */
export function whenIdle(fn: () => void, timeout = 2000) {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout });
  else setTimeout(fn, 600);
}
