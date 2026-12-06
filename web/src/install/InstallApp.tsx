import { useEffect, useState } from "react";
import { detectInstallTarget, INSTALL_GUIDES, type InstallTarget } from "./platform";
import { getInstallState, promptInstall, subscribeInstall } from "./install";
import { Icon } from "../dohko/Icon";

function useInstallState() {
  const [state, setState] = useState(getInstallState);
  useEffect(() => subscribeInstall(() => setState(getInstallState())), []);
  return state;
}

function currentTarget(): InstallTarget {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return detectInstallTarget({
    userAgent: navigator.userAgent,
    platform: nav.userAgentData?.platform ?? navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
}

/** Botão "Instalar Dohko IA": convite do navegador em um clique, ou passo a passo para Windows e Mac. */
export function InstallButton({ className = "admin-link install-link", label = "Instalar app" }: { className?: string; label?: string }) {
  const { canPrompt, installed } = useInstallState();
  const [open, setOpen] = useState(false);
  if (installed) return null;

  const click = async () => {
    if (canPrompt && (await promptInstall())) return;
    setOpen(true);
  };

  return (
    <>
      <button type="button" className={className} onClick={click} title="Instalar a Dohko IA no computador ou no celular">
        <Icon name="download" /> {label}
      </button>
      {open && <InstallModal onClose={() => setOpen(false)} />}
    </>
  );
}

export function InstallModal({ onClose }: { onClose: () => void }) {
  const detected = currentTarget();
  const [target, setTarget] = useState<InstallTarget>(detected);
  const guide = INSTALL_GUIDES[target];
  const options: { id: InstallTarget; label: string }[] = [
    { id: "windows-edge", label: "Windows · Edge" },
    { id: "windows-chrome", label: "Windows · Chrome" },
    { id: "mac-safari", label: "Mac · Safari" },
    { id: "mac-chrome", label: "Mac · Chrome" },
    { id: "iphone", label: "iPhone/iPad" },
    { id: "android", label: "Android" },
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal install-modal" role="dialog" aria-modal="true" aria-labelledby="install-title" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="modal-x" onClick={onClose} aria-label="Fechar" title="Fechar"><Icon name="x" size="md" /></button>
        <div className="install-head">
          <img src="/icone-192.png" alt="" width={56} height={56} />
          <div>
            <h2 id="install-title">Instalar a Dohko IA</h2>
            <p className="muted small">Abra a Dohko IA como um app, em janela própria, direto do Menu Iniciar, do Dock ou da tela inicial. Não precisa baixar nada.</p>
          </div>
        </div>
        <div className="install-tabs" role="tablist">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="tab"
              aria-selected={target === o.id}
              className={`install-tab ${target === o.id ? "active" : ""}`}
              onClick={() => setTarget(o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <h3 className="install-guide-title">
          {guide.title}
          {target === detected && <span className="tag">seu navegador</span>}
        </h3>
        <ol className="install-steps">
          {guide.steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
        {guide.note && <p className="muted small">{guide.note}</p>}
        <button type="button" className="btn primary block" onClick={onClose}>Entendi</button>
      </div>
    </div>
  );
}
