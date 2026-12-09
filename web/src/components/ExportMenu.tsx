import { useEffect, useRef, useState } from "react";
import { api, ApiError, fmt, type Balance } from "../api";
import { Icon } from "../dohko/Icon";

/** Preço por versão e a versão já paga (pagar libera repetir a ação nessa versão sem cobrar de novo). */
export interface PaidAction {
  price: number;
  unlockedVersion: number;
}

const credits = (n: number) => `${fmt(n)} crédito${n === 1 ? "" : "s"}`;
export const isUnlocked = (a: PaidAction, version: number) => a.price === 0 || (version > 0 && a.unlockedVersion === version);

type Problem = { text: string; credits?: boolean };
function problemOf(e: unknown, fallback: string): Problem {
  if (e instanceof ApiError && e.code === "SALDO_INSUFICIENTE")
    return { text: `Faltam créditos de plano ou recarga (você tem ${fmt(e.data?.available ?? 0)}). Os créditos grátis do dia não valem aqui.`, credits: true };
  if (e instanceof ApiError && e.code === "LIMITE_DO_MEMBRO") return { text: "Você chegou ao seu limite mensal de créditos. Fale com o dono da equipe." };
  const gh: Record<string, string> = {
    GITHUB_TOKEN_INVALIDO: "O GitHub não aceitou o token. Confira se ele foi copiado inteiro e não venceu.",
    GITHUB_SEM_PERMISSAO: "O token não tem permissão de escrita neste repositório (Contents: Read and write).",
    GITHUB_REPOSITORIO_NAO_ENCONTRADO: "Repositório ou ramo não encontrado. Confira o nome (dono/repositório) e se o token tem acesso a ele.",
    GITHUB_CONFLITO: "O GitHub recusou por conflito no arquivo. Tente de novo em instantes.",
    GITHUB_INDISPONIVEL: "O GitHub não respondeu. Tente de novo em instantes.",
    ENTRADA_INVALIDA: "Confira o repositório (dono/repositório), o ramo, o caminho do arquivo e o token.",
  };
  if (e instanceof ApiError && gh[e.code]) return { text: gh[e.code] };
  return { text: fallback };
}

function ProblemBox({ p, onNeedCredits }: { p: Problem | null; onNeedCredits?: () => void }) {
  if (!p) return null;
  return (
    <div className="form-error">
      {p.text}
      {p.credits && onNeedCredits && <button className="btn gold sm dl-plans" onClick={onNeedCredits}>Ver planos</button>}
    </div>
  );
}

interface DownloadProps {
  convId: string;
  version: number;
  title: string;
  action: PaidAction;
  onDone: (version: number, balance: Balance) => void;
  onNeedCredits?: () => void;
}

/** Baixar o código: o servidor cobra uma vez por versão e devolve o HTML. Usado no menu Exportar e na aba Código. */
export function DownloadPanel({ convId, version, title, action, onDone, onNeedCredits }: DownloadProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const unlocked = isUnlocked(action, version);

  const download = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.download(convId);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([r.html], { type: "text/html" }));
      a.download = r.filename || `${title.toLowerCase().replace(/[^a-z0-9]+/gi, "-").slice(0, 40) || "app"}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      onDone(r.version, r.balance);
    } catch (e) {
      setProblem(problemOf(e, "Não foi possível baixar agora. Tente de novo."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <strong>Baixar o código da versão {version}</strong>
      {unlocked ? (
        <span className="muted small">Esta versão já está liberada: baixar de novo não cobra.</span>
      ) : (
        <span className="muted small">
          Custa <strong>{credits(action.price)}</strong> de plano ou recarga, uma vez por versão. Libera também a aba Código desta versão.
        </span>
      )}
      <ProblemBox p={problem} onNeedCredits={onNeedCredits} />
      <div className="pub-actions">
        <button className="btn primary sm" disabled={busy} onClick={download}>
          <Icon name="download" size="sm" /> {busy ? "Baixando…" : unlocked ? "Baixar" : `Baixar por ${credits(action.price)}`}
        </button>
      </div>
    </>
  );
}

const GH_KEY = "dohko:github";
const loadGh = (convId: string, lastRepo: string | null) => {
  try {
    const all = JSON.parse(localStorage.getItem(GH_KEY) ?? "{}") as Record<string, { repo: string; branch: string; path: string }>;
    return all[convId] ?? { repo: lastRepo ?? "", branch: "main", path: "index.html" };
  } catch {
    return { repo: lastRepo ?? "", branch: "main", path: "index.html" };
  }
};

/** Enviar o código para um repositório do GitHub. O token vai só neste envio: não é salvo no navegador nem na Dohko. */
function GithubPanel({ convId, version, action, lastRepo, onDone, onNeedCredits }: { convId: string; version: number; action: PaidAction; lastRepo: string | null; onDone: (version: number, balance: Balance) => void; onNeedCredits?: () => void }) {
  const [form, setForm] = useState(() => loadGh(convId, lastRepo));
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [commit, setCommit] = useState<string | null>(null);
  const unlocked = isUnlocked(action, version);

  const send = async () => {
    setBusy(true);
    setProblem(null);
    setCommit(null);
    try {
      const r = await api.githubPush(convId, { token: token.trim(), repo: form.repo.trim(), branch: form.branch.trim() || "main", path: form.path.trim() || "index.html" });
      try {
        const all = JSON.parse(localStorage.getItem(GH_KEY) ?? "{}");
        localStorage.setItem(GH_KEY, JSON.stringify({ ...all, [convId]: form }));
      } catch {
        /* sem storage disponível */
      }
      setToken("");
      setCommit(r.commitUrl ?? "");
      onDone(r.version, r.balance);
    } catch (e) {
      setProblem(problemOf(e, "Não foi possível enviar agora. Tente de novo."));
    } finally {
      setBusy(false);
    }
  };

  const set = (k: "repo" | "branch" | "path") => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <>
      <strong>Enviar a versão {version} para o GitHub</strong>
      {unlocked ? (
        <span className="muted small">Esta versão já está liberada: enviar de novo não cobra.</span>
      ) : (
        <span className="muted small">Custa <strong>{credits(action.price)}</strong> de plano ou recarga, uma vez por versão.</span>
      )}
      <label className="small">
        Repositório
        <input value={form.repo} onChange={set("repo")} placeholder="sua-conta/meu-app" autoComplete="off" />
      </label>
      <div className="gh-row">
        <label className="small">
          Ramo
          <input value={form.branch} onChange={set("branch")} placeholder="main" autoComplete="off" />
        </label>
        <label className="small">
          Arquivo
          <input value={form.path} onChange={set("path")} placeholder="index.html" autoComplete="off" />
        </label>
      </div>
      <label className="small">
        Token de acesso do GitHub
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" autoComplete="off" />
      </label>
      <span className="muted small">
        Crie em{" "}
        <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">github.com/settings/personal-access-tokens</a>{" "}
        com acesso ao repositório e permissão Contents: Read and write. O token é usado só neste envio e não fica salvo.
      </span>
      <ProblemBox p={problem} onNeedCredits={onNeedCredits} />
      {commit !== null && (
        <div className="form-ok" role="status">
          <Icon name="check-circle" /> Enviado.{commit && <> <a href={commit} target="_blank" rel="noopener noreferrer">Ver no GitHub</a></>}
        </div>
      )}
      <div className="pub-actions">
        <button className="btn primary sm" disabled={busy || !token.trim() || !form.repo.trim()} onClick={send}>
          <Icon name="upload" size="sm" /> {busy ? "Enviando…" : unlocked ? "Enviar" : `Enviar por ${credits(action.price)}`}
        </button>
      </div>
    </>
  );
}

interface MenuProps {
  convId: string;
  version: number;
  title: string;
  disabled: boolean;
  download: PaidAction;
  github: PaidAction & { lastRepo: string | null };
  onDownloaded: (version: number, balance: Balance) => void;
  onGithubSent: (version: number, balance: Balance) => void;
  onNeedCredits?: () => void;
}

/** Botão "Exportar" do construtor: baixar o arquivo ou enviar ao GitHub, ambos pagos por versão. */
export function ExportMenu({ convId, version, title, disabled, download, github, onDownloaded, onGithubSent, onNeedCredits }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "download" | "github">("menu");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <div className="pub" ref={ref}>
      <button className="btn ghost sm" disabled={disabled} onClick={() => { setView("menu"); setOpen(!open); }} aria-expanded={open} title="Baixar o código ou enviar ao GitHub">
        <Icon name="download" size="sm" /> Exportar
      </button>
      {open && (
        <div className="pub-menu">
          {view === "menu" && (
            <>
              <strong>Exportar o código</strong>
              <span className="muted small">Na Dohko o app fica no ar com link próprio, dados salvos, Pix e correção automática de erros. Fora dela, você cuida da hospedagem.</span>
              <button className="export-option" onClick={() => setView("download")}>
                <Icon name="download" />
                <span><strong>Baixar arquivo</strong><span className="muted small">{isUnlocked(download, version) ? "Versão liberada" : `${credits(download.price)} por versão`}</span></span>
              </button>
              <button className="export-option" onClick={() => setView("github")}>
                <Icon name="upload" />
                <span><strong>Enviar para o GitHub</strong><span className="muted small">{isUnlocked(github, version) ? "Versão liberada" : `${credits(github.price)} por versão`}</span></span>
              </button>
            </>
          )}
          {view !== "menu" && <button className="link small" onClick={() => setView("menu")}><Icon name="chevron-left" size="sm" /> Voltar</button>}
          {view === "download" && <DownloadPanel convId={convId} version={version} title={title} action={download} onDone={onDownloaded} onNeedCredits={onNeedCredits} />}
          {view === "github" && <GithubPanel convId={convId} version={version} action={github} lastRepo={github.lastRepo} onDone={onGithubSent} onNeedCredits={onNeedCredits} />}
        </div>
      )}
    </div>
  );
}
