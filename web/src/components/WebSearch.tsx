import { useState } from "react";
import type { WebSearchMode, WebSource } from "../api";
import { Icon } from "../dohko/Icon";

const KEY = "dohko:web";
const NEXT: Record<WebSearchMode, WebSearchMode> = { auto: "on", on: "off", off: "auto" };
const LABEL: Record<WebSearchMode, string> = { auto: "Web: automático", on: "Web: sempre", off: "Web: desligada" };
const HELP: Record<WebSearchMode, string> = {
  auto: "A Dohko pesquisa na web quando a pergunta depende de informação atual (preços, notícias, placares). Clique para pesquisar sempre.",
  on: "Toda pergunta pesquisa na web antes de responder e cita as fontes. Clique para desligar.",
  off: "Respostas sem pesquisar na web. Clique para voltar ao automático.",
};

/** Preferência da busca na web, guardada no navegador. */
export function useWebSearchMode() {
  const [mode, setMode] = useState<WebSearchMode>(() => {
    try {
      const v = localStorage.getItem(KEY);
      return v === "on" || v === "off" ? v : "auto";
    } catch {
      return "auto";
    }
  });
  const set = (m: WebSearchMode) => {
    setMode(m);
    try {
      localStorage.setItem(KEY, m);
    } catch {
      /* sem storage disponível */
    }
  };
  return [mode, set] as const;
}

/** Botão do composer: alterna automático → sempre → desligada. Acende quando a mensagem vai pesquisar. */
export function WebSearchToggle({ mode, onChange, willSearch }: { mode: WebSearchMode; onChange: (m: WebSearchMode) => void; willSearch: boolean }) {
  return (
    <button
      type="button"
      className={`web-btn ${mode} ${willSearch ? "active" : ""}`}
      onClick={() => onChange(NEXT[mode])}
      title={HELP[mode] + (willSearch ? " Esta mensagem vai pesquisar." : "")}
      aria-label={LABEL[mode]}
    >
      <Icon name="globe" size="sm" /> <span className="web-btn-label">{mode === "auto" ? (willSearch ? "Web" : "Auto") : mode === "on" ? "Web" : "Sem web"}</span>
    </button>
  );
}

/** Lista de fontes abaixo da resposta. */
export function MessageSources({ sources }: { sources: WebSource[] }) {
  return (
    <div className="msg-sources">
      <span className="msg-sources-head"><Icon name="link" size="sm" /> Fontes</span>
      {sources.map((s, i) => (
        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="source-chip" title={s.url}>
          <span className="source-n">{i + 1}</span>
          {s.title}
          <span className="source-host">{host(s.url)}</span>
        </a>
      ))}
    </div>
  );
}

function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
