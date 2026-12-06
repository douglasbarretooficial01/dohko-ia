import { useEffect, useMemo, useRef, useState } from "react";
import { api, type PreviewError, type Published } from "../api";
import { Segmented } from "../ui/Segmented";
import { AppDataPanel } from "./AppDataPanel";
import { Icon } from "../dohko/Icon";

/**
 * Vigia de erros da prévia: avisa a Dohko (postMessage) quando o JavaScript do app quebra, para a correção automática.
 * Ignora "Script error." (erro de biblioteca de outro site, sem detalhe para consertar) e imagens que não carregaram.
 * O link publicado (/p/…) não leva este script; no arquivo baixado ele não faz nada (não há Dohko para ouvir).
 */
const ERROR_WATCH = `<script>(function(){var n=0,q=[],t;function rep(m,l){m=String(m||"");if(!m||/^Script error\\.?$/i.test(m)||n>=5)return;n++;q.push({message:m.slice(0,500),line:l||null});clearTimeout(t);t=setTimeout(function(){parent.postMessage({dohkoPreviewErrors:q.splice(0)},"*")},1200)}addEventListener("error",function(e){var el=e.target;if(el&&el!==window){if(el.tagName==="SCRIPT"&&el.src)rep("Não foi possível carregar o script "+el.src);return}rep(e.message,e.lineno)},true);addEventListener("unhandledrejection",function(e){var r=e.reason;rep(r&&r.message?r.message:r)})})();</script>`;

/** Liga o app ao cofre de dados de teste (mesma ideia do link publicado, que usa o cofre "publicado"). */
function withSdk(html: string, dataApi: string | null) {
  const cfg = dataApi ? JSON.stringify({ api: location.origin + dataApi, mode: "test" }).replace(/</g, "\\u003c") : null;
  const tags = ERROR_WATCH + (cfg ? `<script>window.__DOHKO=${cfg};</script><script src="${location.origin}/sdk.js"></script>` : "");
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tags);
  return tags + html;
}

interface Props {
  /** conversa visível agora (em segundo plano, a aba Dados não fica consultando o servidor) */
  active?: boolean;
  convId: string;
  dataApi: string | null;
  html: string | null;
  version: number;
  title: string;
  building: boolean;
  published: Published | null;
  onPublished: (p: Published | null) => void;
  /** o app da prévia quebrou (erro de JavaScript): a Dohko tenta consertar de graça */
  onPreviewErrors?: (version: number, errors: PreviewError[]) => void;
  /** correção automática em andamento */
  fixing?: boolean;
}

export function Preview({ active = true, convId, dataApi, html: rawHtml, version, title, building, published, onPublished, onPreviewErrors, fixing }: Props) {
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [tab, setTab] = useState<"preview" | "code" | "data">("preview");
  // mesma string entre renders: o iframe só recarrega quando o app muda de versão
  const html = useMemo(() => (rawHtml ? withSdk(rawHtml, dataApi) : null), [rawHtml, dataApi]);
  const [pubOpen, setPubOpen] = useState(false);
  const [pubBusy, setPubBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const pubRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const link = published ? `${location.origin}/p/${published.slug}` : "";

  useEffect(() => {
    const close = (e: MouseEvent) => !pubRef.current?.contains(e.target as Node) && setPubOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  // erros que o vigia da prévia manda; só aceita mensagens do próprio iframe desta prévia
  const errorsRef = useRef(onPreviewErrors);
  errorsRef.current = onPreviewErrors;
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const list = (e.data as { dohkoPreviewErrors?: unknown })?.dohkoPreviewErrors;
      if (!Array.isArray(list) || !list.length) return;
      const errors = list
        .filter((x): x is PreviewError => !!x && typeof x.message === "string" && !!x.message.trim())
        .map((x) => ({ message: x.message.slice(0, 500), line: typeof x.line === "number" ? x.line : null }))
        .slice(0, 5);
      if (errors.length) errorsRef.current?.(version, errors);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [version]);

  const publish = async () => {
    setPubBusy(true);
    try {
      const r = await api.publish(convId);
      onPublished({ slug: r.slug, version: r.version, at: new Date().toISOString() });
      setPubOpen(true);
    } finally {
      setPubBusy(false);
    }
  };

  const unpublish = async () => {
    setPubBusy(true);
    try {
      await api.unpublish(convId);
      onPublished(null);
    } finally {
      setPubBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* navegador sem permissão de área de transferência */
    }
  };

  const download = () => {
    if (!html) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/gi, "-").slice(0, 40) || "app"}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const openTab = () => {
    if (!html) return;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    window.open(url, "_blank", "noopener");
  };

  return (
    <section className="preview">
      <header className="preview-head">
        <Segmented
          label="Seções do app"
          value={tab}
          onChange={setTab}
          items={[
            { id: "preview", label: "Prévia" },
            { id: "data", label: "Dados" },
            { id: "code", label: "Código" },
          ]}
        />
        {version > 0 && <span className="tag">versão {version}</span>}
        {fixing ? <span className="building small"><Icon name="wrench" size="sm" /> consertando um erro (grátis)…</span> : building && <span className="building small"><Icon name="clock" size="sm" /> construindo…</span>}
        <div className="spacer" />
        <Segmented
          className="device-seg"
          label="Tamanho da prévia"
          value={device}
          onChange={setDevice}
          items={[
            { id: "desktop", label: <Icon name="monitor" label="Computador" />, title: "Computador" },
            { id: "mobile", label: <Icon name="smartphone" label="Celular" />, title: "Celular" },
          ]}
        />
        <button className="btn ghost sm" disabled={!html} onClick={openTab}><Icon name="external" size="sm" /> Abrir</button>
        <button className="btn ghost sm" disabled={!html} onClick={download}>Baixar</button>
        <div className="pub" ref={pubRef}>
          <button className={`btn sm ${published ? "ghost live" : "gold"}`} disabled={!html || pubBusy} onClick={() => (published ? setPubOpen(!pubOpen) : publish())}>
            {published ? "● No ar" : pubBusy ? "Publicando…" : "Publicar"}
          </button>
          {pubOpen && published && (
            <div className="pub-menu">
              <strong>Seu app está no ar</strong>
              <span className="muted small">Qualquer pessoa com o link pode usar.</span>
              <div className="pub-link">
                <input readOnly value={link} onFocus={(e) => e.target.select()} />
                <button className="btn primary sm" onClick={copy}>{copied ? <><Icon name="check" size="sm" /> Copiado</> : "Copiar"}</button>
              </div>
              <div className="pub-actions">
                <a className="btn ghost sm" href={link} target="_blank" rel="noopener"><Icon name="external" size="sm" /> Abrir</a>
                {version > published.version && (
                  <button className="btn gold sm" disabled={pubBusy} onClick={publish}>Atualizar para a versão {version}</button>
                )}
                <button className="link small danger" disabled={pubBusy} onClick={unpublish}>Despublicar</button>
              </div>
              {version > published.version && <span className="muted small">O link mostra a versão {published.version}; a prévia está na versão {version}.</span>}
            </div>
          )}
        </div>
      </header>
      <div className="preview-body">
        {tab === "data" && active && <AppDataPanel convId={convId} published={!!published} />}
        {tab !== "data" && !html && (
          <div className="preview-empty muted">
            <div className="preview-glyph"><Icon name="zap" size="xl" /></div>
            {building ? "Construindo a primeira versão do seu app…" : "A prévia do seu app aparece aqui."}
          </div>
        )}
        {tab === "code" && html && <pre className="code">{rawHtml}</pre>}
        {/* a prévia continua montada nas outras abas: voltar para ela é instantâneo e o app não perde o estado */}
        {html && (
          <div className={`frame-wrap ${device}`} hidden={tab !== "preview"}>
            {/* sandbox: o app gerado roda isolado, sem acesso à sessão da Dohko */}
            <iframe ref={frameRef} title="Prévia do app" sandbox="allow-scripts allow-forms allow-popups allow-modals" srcDoc={html} />
          </div>
        )}
      </div>
    </section>
  );
}
