import { Suspense, useCallback, useEffect, useState } from "react";
import { api, ApiError, type ConvSummary, type ExpertSummary, type ImagesInfo, type Me, type ModelInfo } from "./api";
import { Auth } from "./components/Auth";
import { ChangePassword } from "./components/ChangePassword";
import { Sidebar } from "./components/Sidebar";
import { Workspace } from "./components/Workspace";
import { HostedApps } from "./components/HostedApps";
import { KeepMounted } from "./ui/KeepMounted";
import { lazyWithPreload, whenIdle } from "./ui/lazy";
import { forgetConversation, prefetchConversation } from "./ui/prefetch";
import { navigate, parseRoute, routePath, usePathname } from "./ui/router";
import { Icon } from "./dohko/Icon";

// telas pouco usadas saem do pacote inicial e são pré-carregadas com o navegador ocioso
const AdminPanel = lazyWithPreload(() => import("./components/AdminPanel").then((m) => ({ default: m.AdminPanel })));
const PlansModal = lazyWithPreload(() => import("./components/PlansModal").then((m) => ({ default: m.PlansModal })));
const ExpertsModal = lazyWithPreload(() => import("./components/ExpertsModal").then((m) => ({ default: m.ExpertsModal })));
const TeamModal = lazyWithPreload(() => import("./components/TeamModal").then((m) => ({ default: m.TeamModal })));
const PasswordModal = lazyWithPreload(() => import("./components/PasswordModal").then((m) => ({ default: m.PasswordModal })));

/** Quantas conversas ficam vivas (montadas e escondidas) para a troca ser instantânea. */
const KEEP_ALIVE = 4;

export interface ModelsData {
  auto: { id: string; label: string; description: string };
  models: ModelInfo[];
  /** Geração de imagens no chat (ausente em servidores antigos). */
  images?: ImagesInfo;
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [models, setModels] = useState<ModelsData | null>(null);
  const [convs, setConvs] = useState<ConvSummary[]>([]);
  const route = parseRoute(usePathname());
  const activeId = route.name === "conv" ? route.id : null;
  const adminOpen = route.name === "admin";
  // conversas abertas recentemente, da mais recente para a mais antiga (ficam montadas)
  const [alive, setAlive] = useState<string[]>([]);
  const [plansOpen, setPlansOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [experts, setExperts] = useState<ExpertSummary[]>([]);
  const [expertsOpen, setExpertsOpen] = useState<{ id?: string | null } | null>(null);
  const [teamOpen, setTeamOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [invite] = useState(() => new URLSearchParams(location.search).get("convite"));
  const [resetToken, setResetToken] = useState(() => new URLSearchParams(location.search).get("redefinir"));
  const [ssoError] = useState(() => new URLSearchParams(location.search).get("sso_erro"));

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  }, []);

  const refreshMe = useCallback(() => api.me().then(setMe).catch(() => {}), []);
  const refreshConvs = useCallback(() => api.conversations().then(setConvs).catch(() => {}), []);
  const refreshExperts = useCallback(() => api.experts().then(setExperts).catch(() => {}), []);

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch((e) => {
        if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      })
      .finally(() => setLoading(false));
    const p = new URLSearchParams(location.search).get("pagamento");
    if (p) {
      flash(
        p === "sucesso"
          ? "Pagamento aprovado! Seus créditos entram em instantes."
          : p === "hospedagem"
            ? "Pagamento aprovado! Seu app entra no ar em instantes."
            : "Pagamento cancelado.",
      );
      history.replaceState(null, "", location.pathname);
    }
  }, [flash]);

  useEffect(() => {
    if (!me || me.mustChangePassword) return;
    api.models().then(setModels);
    refreshConvs();
    refreshExperts();
  }, [me?.user.id, me?.workspace.id, refreshConvs, refreshExperts]); // eslint-disable-line react-hooks/exhaustive-deps

  // abrir uma conversa a coloca no topo das "vivas"; a mais antiga além do limite é desmontada
  useEffect(() => {
    if (activeId) setAlive((a) => (a[0] === activeId ? a : [activeId, ...a.filter((x) => x !== activeId)].slice(0, KEEP_ALIVE)));
  }, [activeId]);

  // com tudo carregado, baixa em segundo plano as telas que abrem por clique
  useEffect(() => {
    if (!me || me.mustChangePassword) return;
    whenIdle(() => {
      PlansModal.preload();
      ExpertsModal.preload();
      TeamModal.preload();
      PasswordModal.preload();
      if (me.isAdmin) AdminPanel.preload();
    });
  }, [me?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // /painel aberto por quem não é administrador volta para o início
  useEffect(() => {
    if (me && adminOpen && !me.isAdmin) navigate(routePath.home(), { replace: true });
  }, [me, adminOpen]);

  const closeAll = () => {
    setAlive([]);
    forgetConversation();
    navigate(routePath.home(), { replace: true });
  };

  // já logado e abriu um link de convite: entra na equipe
  useEffect(() => {
    if (!me || !invite) return;
    history.replaceState(null, "", "/");
    api
      .acceptInvite(invite)
      .then(() => api.me().then(setMe))
      .then(() => flash("Você entrou na equipe!"))
      .catch((e) => flash(e instanceof ApiError && e.code === "CONVITE_JA_USADO" ? "Este convite já foi usado." : "Convite inválido ou expirado."));
  }, [me?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchWorkspace = async (id: string) => {
    await api.switchWorkspace(id);
    closeAll();
    setMe(await api.me());
  };

  const newConversation = async (kind: "chat" | "build", expertId?: string) => {
    const c = await api.createConversation(kind, expertId);
    prefetchConversation(c.id);
    setConvs((cs) => [c, ...cs]);
    navigate(routePath.conv(c.id));
    setMenuOpen(false);
  };

  const logout = async () => {
    await api.logout();
    setMe(null);
    setConvs([]);
    closeAll();
  };

  useEffect(() => {
    if (ssoError) history.replaceState(null, "", "/");
  }, [ssoError]);

  if (loading) return <div className="splash"><div className="logo-mark big"><img src="/dohko-icone.png" alt="Dohko" /></div></div>;
  // link de redefinição de senha tem prioridade, mesmo com alguém logado neste navegador
  if (!me || resetToken)
    return (
      <Auth
        invite={invite}
        resetToken={resetToken}
        ssoError={ssoError}
        onAuth={(m) => {
          if (invite || resetToken) history.replaceState(null, "", "/");
          setResetToken(null);
          setMe(m);
          if (resetToken) flash("Senha alterada. Você já está dentro.");
        }}
      />
    );

  if (me.mustChangePassword)
    return (
      <ChangePassword
        me={me}
        onDone={(m) => {
          setMe(m);
          flash("Senha criada. Bem-vindo(a) à Dohko IA!");
        }}
        onLogout={logout}
      />
    );

  return (
    <div className={`shell ${menuOpen ? "menu-open" : ""}`}>
      <Sidebar
        me={me}
        convs={convs}
        activeId={activeId}
        onSelect={(id) => {
          navigate(routePath.conv(id));
          setMenuOpen(false);
        }}
        onPrefetch={(id) => !alive.includes(id) && prefetchConversation(id)}
        onAdmin={() => {
          navigate(routePath.admin());
          setMenuOpen(false);
        }}
        onAdminHover={() => AdminPanel.preload()}
        adminActive={adminOpen}
        appsActive={route.name === "apps"}
        onApps={() => {
          navigate(routePath.apps());
          setMenuOpen(false);
        }}
        onNew={newConversation}
        onDelete={async (id) => {
          await api.remove(id);
          setConvs((cs) => cs.filter((c) => c.id !== id));
          setAlive((a) => a.filter((x) => x !== id));
          forgetConversation(id);
          if (activeId === id) navigate(routePath.home(), { replace: true });
        }}
        onPlans={() => setPlansOpen(true)}
        onLogout={logout}
        experts={experts}
        onExpertChat={(id) => newConversation("chat", id)}
        onExperts={() => {
          setExpertsOpen({});
          setMenuOpen(false);
        }}
        onTeam={() => {
          setTeamOpen(true);
          setMenuOpen(false);
        }}
        onSwitchWorkspace={switchWorkspace}
        onPassword={() => {
          setPasswordOpen(true);
          setMenuOpen(false);
        }}
      />
      <div className="backdrop" onClick={() => setMenuOpen(false)} />
      <main className="main">
        <button className="menu-btn" onClick={() => setMenuOpen(true)} aria-label="Abrir menu" title="Abrir menu"><Icon name="list" size="md" /></button>
        {/* Dohko UI: cada tela fica montada depois de aberta; trocar só mostra/esconde */}
        <KeepMounted active={route.name === "home"}>
          <Home name={me.user.name} onNew={newConversation} />
        </KeepMounted>
        <KeepMounted active={route.name === "apps"}>
          <HostedApps active={route.name === "apps"} onOpen={(id) => navigate(routePath.conv(id))} onNew={() => newConversation("build")} />
        </KeepMounted>
        {me.isAdmin && (
          <KeepMounted active={adminOpen}>
            <Suspense fallback={<div className="d-loading" />}>
              <AdminPanel superAdmin={me.isSuperAdmin} onClose={() => navigate(routePath.home())} />
            </Suspense>
          </KeepMounted>
        )}
        {models
          ? alive.map((id) => (
              <div key={id} className="d-view" hidden={id !== activeId}>
                <Workspace
                  convId={id}
                  active={id === activeId}
                  models={models}
                  onBalance={(balance) => setMe((m) => (m ? { ...m, balance } : m))}
                  onTitle={(title) => setConvs((cs) => cs.map((c) => (c.id === id ? { ...c, title } : c)))}
                  onActivity={refreshConvs}
                  onNeedCredits={() => setPlansOpen(true)}
                  onMissing={() => {
                    setAlive((a) => a.filter((x) => x !== id));
                    if (id === activeId) navigate(routePath.home(), { replace: true });
                  }}
                />
              </div>
            ))
          : activeId && <div className="d-view d-loading" />}
      </main>
      <Suspense fallback={null}>
      {plansOpen && (
        <PlansModal
          me={me}
          onClose={() => {
            setPlansOpen(false);
            refreshMe();
          }}
          onError={flash}
        />
      )}
      {expertsOpen && models && (
        <ExpertsModal
          models={models}
          initialId={expertsOpen.id}
          onClose={() => setExpertsOpen(null)}
          onChanged={refreshExperts}
          onStart={(id) => {
            setExpertsOpen(null);
            newConversation("chat", id);
          }}
        />
      )}
      {teamOpen && <TeamModal me={me} onClose={() => setTeamOpen(false)} />}
      {passwordOpen && <PasswordModal onClose={() => setPasswordOpen(false)} onDone={() => { setPasswordOpen(false); flash("Senha alterada. Outros aparelhos conectados vão pedir login de novo."); }} />}
      </Suspense>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Home({ name, onNew }: { name: string; onNew: (k: "chat" | "build") => void }) {
  return (
    <div className="home">
      <div className="logo-mark big"><img src="/dohko-icone.png" alt="Dohko" /></div>
      <h1>Olá, {name.split(" ")[0]}. O que vamos fazer hoje?</h1>
      <p className="muted">Converse com a Dohko IA Online ou descreva um app e veja ele nascer.</p>
      <div className="home-cards">
        <button className="home-card" onClick={() => onNew("chat")}>
          <span className="home-icon"><Icon name="message" size="lg" /></span>
          <strong>Conversar</strong>
          <span className="muted">Os modelos da Dohko IA Online em um só lugar. O Dohko One escolhe o modelo certo para cada pedido.</span>
        </button>
        <button className="home-card" onClick={() => onNew("build")}>
          <span className="home-icon"><Icon name="zap" size="lg" /></span>
          <strong>Criar um app</strong>
          <span className="muted">Descreva o que precisa e receba um app funcionando, com prévia ao vivo.</span>
        </button>
      </div>
    </div>
  );
}
