import { useEffect, useState } from "react";
import { api, fmt, type HostedApp } from "../api";
import { Icon } from "../dohko/Icon";
import { isPlainClick, routePath } from "../ui/router";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const day = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");

/**
 * "Apps no ar": os apps publicados pela pessoa, hospedados na própria Dohko.
 * Daqui ela copia o link, abre, vê os dados recebidos e volta a editar, sem sair da suíte.
 */
export function HostedApps({ active, onOpen, onNew }: { active: boolean; onOpen: (id: string) => void; onNew: () => void }) {
  const [apps, setApps] = useState<HostedApp[] | null>(null);
  const [price, setPrice] = useState(0);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  // recarrega sempre que a tela volta a aparecer (publicações novas, dados recebidos)
  useEffect(() => {
    if (!active) return;
    let live = true;
    setError(false);
    api
      .hostedApps()
      .then((r) => {
        if (!live) return;
        setApps(r.apps);
        setPrice(r.hostingPriceBRL);
      })
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [active]);

  const copy = async (a: HostedApp) => {
    try {
      await navigator.clipboard.writeText(location.origin + a.url);
      setCopied(a.id);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* navegador sem permissão de área de transferência */
    }
  };

  return (
    <div className="hosted">
      <header className="hosted-head">
        <h2><Icon name="globe" /> Apps no ar</h2>
        <p className="muted">
          Seus apps ficam hospedados aqui na Dohko, com link próprio, dados salvos, Pix e correção automática de erros, sem servidor nem domínio para configurar.
          {price > 0 && <> Hospedagem: <strong>{brl(price)} por mês</strong> por app.</>}
        </p>
      </header>
      {!apps && !error && <div className="d-loading" />}
      {error && <div className="form-error">Não foi possível carregar seus apps. Tente de novo.</div>}
      {apps && apps.length === 0 && (
        <div className="hosted-empty">
          <Icon name="zap" size="xl" />
          <p>Nenhum app no ar ainda. Crie um app e clique em <strong>Publicar</strong>: ele aparece aqui com o link para compartilhar.{price > 0 && <> A hospedagem custa {brl(price)} por mês por app.</>}</p>
          <button className="btn primary" onClick={onNew}><Icon name="zap" /> Criar um app</button>
        </div>
      )}
      {apps && apps.length > 0 && (
        <div className="hosted-grid">
          {apps.map((a) => {
            const outdated = a.currentVersion > a.publishedVersion;
            const status = !a.hostingActive ? "Fora do ar: renove a hospedagem para voltar." : price > 0 && a.hostingUntil ? (a.hostingTrial ? `Período de cortesia até ${day(a.hostingUntil)}. Abra o app e contrate a hospedagem para continuar no ar.` : a.hostingRenews ? `Hospedagem renova em ${day(a.hostingUntil)}.` : `Hospedagem cancelada: fica no ar até ${day(a.hostingUntil)}.`) : null;
            return (
              <div key={a.id} className="hosted-card">
                <div className="hosted-top">
                  <strong title={a.title}>{a.title}</strong>
                  {a.hostingActive ? <span className="tag live-tag">● No ar</span> : <span className="tag off-tag">Fora do ar</span>}
                </div>
                <div className="pub-link">
                  <input readOnly value={location.origin + a.url} onFocus={(e) => e.target.select()} aria-label={`Link de ${a.title}`} />
                  <button className="btn primary sm" onClick={() => copy(a)}>{copied === a.id ? <><Icon name="check" size="sm" /> Copiado</> : "Copiar"}</button>
                </div>
                <div className="muted small">
                  Versão {a.publishedVersion} · publicado em {new Date(a.publishedAt).toLocaleDateString("pt-BR")} · {fmt(a.records, 0)} registro{a.records === 1 ? "" : "s"} recebido{a.records === 1 ? "" : "s"}
                </div>
                {status && <div className="muted small">{status}</div>}
                {outdated && <div className="muted small">A prévia está na versão {a.currentVersion}. Abra o app para atualizar o link.</div>}
                <div className="pub-actions">
                  <a className="btn ghost sm" href={a.url} target="_blank" rel="noopener"><Icon name="external" size="sm" /> Abrir</a>
                  <a
                    className="btn gold sm d-link"
                    href={routePath.conv(a.id)}
                    onClick={(e) => {
                      if (!isPlainClick(e)) return;
                      e.preventDefault();
                      onOpen(a.id);
                    }}
                  >
                    <Icon name="pencil" size="sm" /> Editar e ver dados
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
