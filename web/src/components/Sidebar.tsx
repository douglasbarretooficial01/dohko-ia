import { useEffect, useState } from "react";
import type { ConvSummary, ExpertSummary, Me } from "../api";
import { api, fmt } from "../api";
import { isPlainClick, routePath } from "../ui/router";
import { InstallButton } from "../install/InstallApp";
import { Icon, iconForEmoji } from "../dohko/Icon";

const EXPERTS_SHOWN = 3;
const APPS_SHOWN = 5;
const DAY = 24 * 60 * 60 * 1000;

/** Agrupa as conversas pela data da última pergunta (horário local), como no ChatGPT. */
export function groupByDate(convs: ConvSummary[], now = new Date()): { label: string; items: ConvSummary[] }[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const labels = ["Hoje", "Ontem", "Últimos 7 dias", "Últimos 30 dias", "Mais antigas"];
  const groups = labels.map((label) => ({ label, items: [] as ConvSummary[] }));
  for (const c of convs) {
    const t = c.updated_at ? new Date(c.updated_at).getTime() : now.getTime();
    const i = t >= today ? 0 : t >= today - DAY ? 1 : t >= today - 6 * DAY ? 2 : t >= today - 29 * DAY ? 3 : 4;
    groups[i].items.push(c);
  }
  return groups.filter((g) => g.items.length > 0);
}

interface Props {
  me: Me;
  convs: ConvSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onPrefetch: (id: string) => void;
  onAdminHover: () => void;
  adminActive?: boolean;
  appsActive?: boolean;
  onApps: () => void;
  onNew: (kind: "chat" | "build") => void;
  onDelete: (id: string) => void;
  onPlans: () => void;
  onLogout: () => void;
  onAdmin: () => void;
  experts: ExpertSummary[];
  onExpertChat: (id: string) => void;
  onExperts: () => void;
  onTeam: () => void;
  onSwitchWorkspace: (id: string) => void;
  onPassword: () => void;
}

export function Sidebar({ me, convs, activeId, onSelect, onPrefetch, onAdminHover, adminActive, appsActive, onApps, onNew, onDelete, onPlans, onLogout, onAdmin, experts, onExpertChat, onExperts, onTeam, onSwitchWorkspace, onPassword }: Props) {
  // conversa criada sem pergunta nenhuma não aparece na lista (só enquanto está aberta)
  const visible = (c: ConvSummary) => c.has_messages !== false || c.id === activeId;
  const chats = convs.filter((c) => c.kind === "chat" && visible(c));
  const apps = convs.filter((c) => c.kind === "build" && (visible(c) || c.artifact_version > 0));
  const b = me.balance;

  // busca nas conversas: título e perguntas feitas (no servidor, com uma pequena espera enquanto digita)
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<ConvSummary[] | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setFound(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api
        .conversations(q)
        .then((r) => live && setFound(r))
        .catch(() => live && setFound([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  const [allApps, setAllApps] = useState(false);
  const shownApps = allApps ? apps : apps.filter((c, i) => i < APPS_SHOWN || c.id === activeId);
  const shownExperts = experts.slice(0, EXPERTS_SHOWN);

  const Item = ({ c }: { c: ConvSummary }) => (
    <div className={`conv ${c.id === activeId ? "active" : ""}`} title={c.title}>
      {/* link de verdade: clique normal troca na hora; Ctrl/Cmd abre em outra aba */}
      <a
        className="conv-main d-link"
        href={routePath.conv(c.id)}
        aria-current={c.id === activeId ? "page" : undefined}
        onPointerEnter={() => onPrefetch(c.id)}
        onFocus={() => onPrefetch(c.id)}
        onClick={(e) => {
          if (!isPlainClick(e)) return;
          e.preventDefault();
          onSelect(c.id);
        }}
      >
        {c.expert_emoji ? <span className="conv-emoji" title={c.expert_name ?? ""}><Icon name={iconForEmoji(c.expert_emoji)} /></span> : <span className="conv-emoji"><Icon name={c.kind === "build" ? "zap" : "message"} /></span>}
        <span className="conv-title">{c.title}</span>
        {c.kind === "build" && c.artifact_version > 0 && <span className="tag">v{c.artifact_version}</span>}
      </a>
      <button
        className="conv-del"
        aria-label="Apagar"
        title="Apagar"
        onClick={(e) => {
          e.stopPropagation();
          onDelete(c.id);
        }}
      >
        <Icon name="trash" size="sm" />
      </button>
    </div>
  );

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="logo-mark"><img src="/dohko-icone.png" alt="Dohko" /></div>
        <span>Dohko IA</span>
      </div>
      <div className="new-buttons">
        <button className="btn primary" onClick={() => onNew("chat")}><Icon name="plus" /> Novo chat</button>
        <button className="btn ghost" onClick={() => onNew("build")}><Icon name="zap" /> Novo app</button>
      </div>

      <label className="side-search">
        <Icon name="search" size="sm" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          placeholder="Buscar nas conversas"
          aria-label="Buscar nas conversas"
        />
      </label>

      <div className="conv-list">
        <div className="section section-row">
          <span>Especialistas</span>
          <button className="link small" onClick={onExperts}>{experts.length ? "gerenciar" : <><Icon name="plus" size="sm" /> criar</>}</button>
        </div>
        {shownExperts.map((e) => (
          <div key={e.id} className="conv" onClick={() => onExpertChat(e.id)} title={`Nova conversa com ${e.name}`}>
            <span className="conv-emoji"><Icon name={iconForEmoji(e.emoji)} /></span>
            <span className="conv-title">{e.name}</span>
          </div>
        ))}
        {experts.length > EXPERTS_SHOWN && (
          <button className="conv more-link small" onClick={onExperts}>Ver todos os especialistas ({experts.length})</button>
        )}
        {experts.length === 0 && (
          <button className="expert-cta" onClick={onExperts}>Crie assistentes com as instruções e os documentos da sua empresa</button>
        )}
        {found ? (
          <>
            <div className="section">Resultados da busca</div>
            {found.length === 0 && <div className="muted small pad">Nada encontrado.</div>}
            {found.map((c) => <Item key={c.id} c={c} />)}
          </>
        ) : (
          <>
            {chats.length === 0 && (
              <>
                <div className="section">Conversas</div>
                <div className="muted small pad">Nenhuma conversa ainda.</div>
              </>
            )}
            {/* últimas perguntas, como no ChatGPT: Hoje, Ontem, Últimos 7 dias… */}
            {groupByDate(chats).map((g) => (
              <div key={g.label} role="group" aria-label={g.label}>
                <div className="section">{g.label}</div>
                {g.items.map((c) => <Item key={c.id} c={c} />)}
              </div>
            ))}
            {apps.length > 0 && (
              <>
                <div className="section">Apps</div>
                {shownApps.map((c) => <Item key={c.id} c={c} />)}
                {apps.length > shownApps.length && (
                  <button className="conv more-link small" onClick={() => setAllApps(true)}>Ver todos os apps ({apps.length})</button>
                )}
              </>
            )}
          </>
        )}
      </div>

      <div className="side-links">
        <a
          className="admin-link d-link"
          href={routePath.apps()}
          aria-current={appsActive ? "page" : undefined}
          onClick={(e) => {
            if (!isPlainClick(e)) return;
            e.preventDefault();
            onApps();
          }}
        >
          <Icon name="globe" /> Apps no ar
        </a>
        <button className="admin-link" onClick={onTeam}><Icon name="users" /> Equipe</button>
        {me.isAdmin && (
          <a
            className="admin-link d-link"
            href={routePath.admin()}
            aria-current={adminActive ? "page" : undefined}
            onPointerEnter={onAdminHover}
            onClick={(e) => {
              if (!isPlainClick(e)) return;
              e.preventDefault();
              onAdmin();
            }}
          >
            <Icon name="dashboard" /> Painel
          </a>
        )}
        <InstallButton />
      </div>
      <div className="credit-card">
        <div className="credit-head">
          <span className="muted small">Créditos</span>
          <span className="plan-pill">{me.workspace.plan?.name ?? "Grátis"}</span>
        </div>
        <div className="credit-total">{fmt(b.total)}</div>
        <div className="credit-rows small">
          <span>Hoje (app): {fmt(b.daily.build)}</span>
          <span>Hoje (chat): {fmt(b.daily.chat)}</span>
          {b.general > 0 && <span>Plano + recargas: {fmt(b.general)}</span>}
        </div>
        <button className="btn gold block" onClick={onPlans}>{me.workspace.planId === "free" ? "Ver planos" : "Comprar créditos"}</button>
      </div>

      <div className="user-row">
        <div className="avatar">{me.user.name[0]?.toUpperCase()}</div>
        <div className="user-info">
          <strong>{me.user.name}</strong>
          {me.workspaces.length > 1 ? (
            <select className="ws-select" value={me.workspace.id} onChange={(e) => onSwitchWorkspace(e.target.value)} title="Trocar de workspace">
              {me.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          ) : (
            <span className="muted small">{me.workspace.name}</span>
          )}
        </div>
        <div className="user-actions">
          <button className="link small" onClick={onPassword} title="Trocar a senha" aria-label="Trocar a senha"><Icon name="key" /></button>
          <button className="link small" onClick={onLogout} title="Sair" aria-label="Sair"><Icon name="log-out" /></button>
        </div>
      </div>
    </aside>
  );
}
