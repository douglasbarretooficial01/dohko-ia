import { useSyncExternalStore } from "react";

/**
 * Dohko UI · roteador mínimo (History API, sem dependências).
 * Cada tela tem endereço próprio: voltar/avançar do navegador funcionam, o F5 mantém a tela
 * e dá para abrir uma conversa em outra aba. A troca de tela não recarrega a página.
 */
export type Route = { name: "home" } | { name: "conv"; id: string } | { name: "admin" } | { name: "apps" };

export function parseRoute(pathname: string): Route {
  const conv = /^\/c\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  if (conv) return { name: "conv", id: conv[1] };
  if (/^\/painel\/?$/.test(pathname)) return { name: "admin" };
  if (/^\/meus-apps\/?$/.test(pathname)) return { name: "apps" };
  return { name: "home" };
}

export const routePath = {
  home: () => "/",
  conv: (id: string) => `/c/${id}`,
  admin: () => "/painel",
  apps: () => "/meus-apps",
};

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(l: () => void) {
  listeners.add(l);
  window.addEventListener("popstate", l);
  return () => {
    listeners.delete(l);
    window.removeEventListener("popstate", l);
  };
}

const getPath = () => location.pathname;

/** Caminho atual; re-renderiza quando muda (navigate ou voltar/avançar). */
export function usePathname() {
  return useSyncExternalStore(subscribe, getPath, getPath);
}

export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (path === location.pathname + location.search) return;
  if (opts.replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  emit();
}

/** Clique normal navega sem recarregar; Ctrl/Cmd/Shift/botão do meio abrem em outra aba como um link comum. */
export function isPlainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
