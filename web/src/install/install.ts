// Guarda o convite de instalação do navegador (Chrome e Edge disparam "beforeinstallprompt")
// e registra o service worker. startInstallSupport() é chamado no main.tsx, antes do React,
// porque o evento pode chegar antes de qualquer tela montar.

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    window.matchMedia?.("(display-mode: window-controls-overlay)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function startInstallSupport(registerWorker: boolean) {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // o botão da Dohko IA mostra o convite na hora certa
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
    notify();
  });
  if (registerWorker && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        /* sem service worker o site continua funcionando; só não instala no Chrome antigo */
      });
    });
  }
}

export interface InstallState {
  canPrompt: boolean; // o navegador oferece instalar em um clique
  installed: boolean; // já está aberto como app (ou acabou de instalar)
}

export function getInstallState(): InstallState {
  return { canPrompt: deferred !== null, installed: installed || isStandalone() };
}

export function subscribeInstall(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Mostra o convite do navegador. Devolve false quando não há convite (aí mostramos o passo a passo). */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null; // o mesmo convite só pode ser usado uma vez
  notify();
  await e.prompt();
  const { outcome } = await e.userChoice;
  if (outcome === "accepted") installed = true;
  notify();
  return true;
}
