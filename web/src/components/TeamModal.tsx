import { useEffect, useState } from "react";
import { api, ApiError, fmt, type AuditEntry, type Me, type SsoSettings, type TeamData } from "../api";
import { AddPeople, inviteMessage } from "./AddPeople";
import { Icon } from "../dohko/Icon";

const ACTIONS: Record<string, string> = {
  "invite.create": "gerou um convite",
  "invite.revoke": "cancelou um convite",
  "member.join": "entrou na equipe",
  "member.remove": "removeu da equipe",
  "member.create": "cadastrou com senha provisória",
  "member.add": "adicionou à equipe",
  "member.temp_password": "gerou nova senha provisória para",
  "account.password_changed": "trocou a própria senha:",
  "member.limit": "mudou o limite de créditos de",
  "expert.create": "criou o especialista",
  "expert.update": "editou o especialista",
  "expert.delete": "excluiu o especialista",
  "expert.file_add": "adicionou à base de conhecimento",
  "expert.file_remove": "removeu da base de conhecimento",
  "app.template": "criou o app a partir de um modelo pronto:",
  "app.publish": "publicou o app",
  "app.republish": "atualizou a publicação do app",
  "app.unpublish": "despublicou o app",
  "app.download": "baixou o código do app",
  "skill.create": "criou a habilidade",
  "skill.update": "editou a habilidade",
  "skill.delete": "excluiu a habilidade",
  "plan.change_requested": "pediu a troca para o plano",
  "plan.paid": "pagamento confirmado do plano",
  "plan.cancel": "assinatura cancelada",
  "topup.paid": "recarga paga de créditos:",
  "sso.configure": "configurou o login corporativo do domínio",
  "sso.remove": "desligou o login corporativo do domínio",
};

const SSO_ERRORS: Record<string, string> = {
  ENTRE_PELO_LOGIN_CORPORATIVO_PRIMEIRO: "Saia e entre pelo botão do Google ou da Microsoft com o e-mail da empresa. Isso comprova que o domínio é seu.",
  DOMINIO_PESSOAL_NAO_PERMITIDO: "Domínios de e-mail pessoal (Gmail, Outlook…) não podem ser usados.",
  DOMINIO_JA_USADO: "Este domínio já está ligado a outro workspace.",
};

type Tab = "members" | "audit" | "sso";

export function TeamModal({ me, onClose }: { me: Me; onClose: () => void }) {
  const [team, setTeam] = useState<TeamData | null>(null);
  const [tab, setTab] = useState<Tab>("members");
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [sso, setSso] = useState<SsoSettings | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [newPass, setNewPass] = useState<{ userId: string; text: string; password: string } | null>(null);
  const isOwner = me.role === "owner";
  const business = !!me.workspace.isBusiness;

  const reload = () =>
    api.team().then((t) => {
      setTeam(t);
      setLimits(Object.fromEntries(t.members.map((m) => [m.id, m.credit_limit == null ? "" : String(m.credit_limit)])));
    });
  useEffect(() => {
    reload();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  useEffect(() => {
    setMsg(null);
    if (tab === "audit" && business && isOwner) api.audit().then(setAudit);
    if (tab === "sso" && business && isOwner) api.ssoSettings().then(setSso);
  }, [tab, business, isOwner]);

  const invite = async () => {
    const r = await api.createInvite();
    setLink(`${location.origin}${r.path}`);
    setCopied(false);
    reload();
  };
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      /* sem permissão */
    }
  };
  const saveLimit = async (userId: string) => {
    const v = limits[userId]?.trim();
    const limit = v === "" ? null : Number(v.replace(",", "."));
    if (limit != null && (Number.isNaN(limit) || limit < 0)) return setMsg("Limite inválido.");
    await api.setMemberLimit(userId, limit);
    setMsg(limit == null ? "Limite removido." : `Limite salvo: ${fmt(limit)} créditos por mês.`);
    reload();
  };
  const saveSso = async (autoJoin: boolean, required: boolean) => {
    try {
      await api.saveSso({ autoJoin, required });
      setSso(await api.ssoSettings());
      setMsg("Login corporativo salvo.");
    } catch (e) {
      setMsg(e instanceof ApiError ? SSO_ERRORS[e.code] ?? e.code : "Não foi possível salvar.");
    }
  };

  const Teaser = ({ what }: { what: string }) => (
    <div className="biz-teaser">
      <strong>{what} faz parte do plano Business.</strong>
      <span className="muted small">Também inclui privacidade reforçada, limites de créditos por pessoa e login corporativo.</span>
    </div>
  );

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal team-modal" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={onClose} aria-label="Fechar" title="Fechar"><Icon name="x" size="md" /></button>
        <h2>Equipe · {me.workspace.name}</h2>
        <p className="muted">Todos usam os mesmos créditos e especialistas. As conversas de cada pessoa continuam privadas.</p>

        {isOwner && (
          <div className="seg tabs">
            <button className={tab === "members" ? "on" : ""} onClick={() => setTab("members")}>Membros</button>
            <button className={tab === "audit" ? "on" : ""} onClick={() => setTab("audit")}>Auditoria</button>
            <button className={tab === "sso" ? "on" : ""} onClick={() => setTab("sso")}>Login corporativo</button>
          </div>
        )}
        {msg && <div className="notice credits" style={{ margin: "12px 0 0" }}><span>{msg}</span></div>}

        {tab === "members" && (
          <>
            {isOwner && (
              <div className="invite-box">
                <div>
                  <strong>Convidar pessoas</strong>
                  <div className="muted small">Gere um link e envie por WhatsApp ou e-mail. Cada link vale para 1 pessoa por 7 dias.</div>
                </div>
                {link ? (
                  <div className="pub-link">
                    <input readOnly value={link} onFocus={(e) => e.target.select()} />
                    <button className="btn primary sm" onClick={copy}>{copied ? <><Icon name="check" size="sm" /> Copiado</> : "Copiar"}</button>
                  </div>
                ) : (
                  <button className="btn gold" onClick={invite}>Gerar link de convite</button>
                )}
                {link && <button className="link small" onClick={invite}>Gerar outro link</button>}
              </div>
            )}

            {isOwner && <AddPeople workspace={me.workspace.name} onAdded={reload} />}

            <table className="table">
              <thead>
                <tr>
                  <th>Pessoa</th>
                  <th>Papel</th>
                  {business && isOwner && <th>Usado no mês</th>}
                  {business && isOwner && <th>Limite mensal</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {team?.members.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <strong>{m.name}</strong> {m.id === me.user.id && <span className="tag">você</span>}
                      <div className="muted small">{m.email}</div>
                      {m.pending && (
                        <div className="small pending-text">
                          Aguardando 1º acesso
                          {m.temp_expires_at && ` · senha provisória ${new Date(m.temp_expires_at) < new Date() ? "vencida" : `vale até ${new Date(m.temp_expires_at).toLocaleDateString("pt-BR")}`}`}
                          {isOwner && (
                            <button
                              className="link small"
                              onClick={async () => {
                                const r = await api.newTempPassword(m.id);
                                setNewPass({ userId: m.id, password: r.password, text: inviteMessage({ name: m.name, email: m.email, password: r.password, expiresAt: r.expiresAt }, me.workspace.name) });
                                reload();
                              }}
                            >
                              · gerar nova senha
                            </button>
                          )}
                        </div>
                      )}
                      {newPass?.userId === m.id && (
                        <div className="new-pass">
                          <code className="temp-pass">{newPass.password}</code>
                          <button className="btn ghost sm" onClick={async () => { try { await navigator.clipboard.writeText(newPass.text); setMsg("Mensagem copiada. Envie para a pessoa."); } catch { /* sem permissão */ } }}>
                            Copiar mensagem
                          </button>
                        </div>
                      )}
                    </td>
                    <td>{m.role === "owner" ? "Dono" : "Membro"}</td>
                    {business && isOwner && <td>{fmt(m.used_this_month ?? 0)}</td>}
                    {business && isOwner && (
                      <td>
                        <div className="limit-cell">
                          <input
                            inputMode="decimal"
                            placeholder="sem limite"
                            value={limits[m.id] ?? ""}
                            onChange={(e) => setLimits({ ...limits, [m.id]: e.target.value })}
                            onKeyDown={(e) => e.key === "Enter" && saveLimit(m.id)}
                          />
                          <button className="link small" onClick={() => saveLimit(m.id)}>salvar</button>
                        </div>
                      </td>
                    )}
                    <td style={{ textAlign: "right" }}>
                      {isOwner && m.id !== me.user.id && (
                        <button className="link small danger" onClick={async () => { await api.removeMember(m.id); reload(); }}>Remover</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {isOwner && !business && <Teaser what="Limite de créditos por pessoa" />}

            {isOwner && team && team.invites.length > 0 && (
              <>
                <h3 className="sub">Convites pendentes</h3>
                {team.invites.map((i) => (
                  <div key={i.token} className="kfile">
                    <span className="muted small">Link …{i.token.slice(-6)} · vence em {new Date(i.expires_at).toLocaleDateString("pt-BR")}</span>
                    <button className="link small danger" onClick={async () => { await api.revokeInvite(i.token); reload(); }}>Cancelar</button>
                  </div>
                ))}
              </>
            )}
            {!isOwner && <p className="muted small">Só o dono do workspace convida e remove pessoas.</p>}
          </>
        )}

        {tab === "audit" &&
          (!business ? (
            <Teaser what="O histórico de auditoria" />
          ) : (
            <div className="audit-list">
              {audit?.length === 0 && <p className="muted">Nenhuma ação registrada ainda.</p>}
              {audit?.map((a) => (
                <div key={a.id} className="audit-row">
                  <span className="muted small audit-when">{new Date(a.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
                  <span>
                    <strong>{a.actor_name ?? "Sistema"}</strong> {ACTIONS[a.action] ?? a.action} {a.target && <em>{a.target}</em>}
                    {a.action === "member.limit" && a.meta && ` → ${a.meta.limit == null ? "sem limite" : `${fmt(Number(a.meta.limit))} créditos`}`}
                  </span>
                </div>
              ))}
            </div>
          ))}

        {tab === "sso" &&
          (!business ? (
            <Teaser what="O login corporativo" />
          ) : !sso ? (
            <p className="muted">Carregando…</p>
          ) : sso.providers.length === 0 ? (
            <p className="muted">O login corporativo ainda não foi configurado neste servidor (faltam as credenciais do Google ou da Microsoft no .env).</p>
          ) : (
            <div className="sso-box">
              {sso.config ? (
                <>
                  <p>
                    Domínio <strong>@{sso.config.domain}</strong> ligado pelo {sso.config.provider === "google" ? "Google Workspace" : "Microsoft 365"}.
                  </p>
                  <label className="check">
                    <input type="checkbox" checked={sso.config.autoJoin} onChange={(e) => saveSso(e.target.checked, sso.config!.required)} />
                    Quem entrar com um e-mail @{sso.config.domain} entra automaticamente nesta equipe
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={sso.config.required} onChange={(e) => saveSso(sso.config!.autoJoin, e.target.checked)} />
                    Exigir o login corporativo: e-mails @{sso.config.domain} não entram com senha
                  </label>
                  <button className="link small danger" onClick={async () => { await api.removeSso(); setSso(await api.ssoSettings()); setMsg("Login corporativo desligado."); }}>
                    Desligar login corporativo
                  </button>
                </>
              ) : sso.verifiedDomain ? (
                <>
                  <p>
                    Você comprovou o domínio <strong>@{sso.verifiedDomain}</strong> ao entrar pelo {sso.verifiedProvider === "google" ? "Google" : "Microsoft"}.
                  </p>
                  <button className="btn gold" onClick={() => saveSso(true, false)}>Ligar login corporativo para @{sso.verifiedDomain}</button>
                </>
              ) : (
                <p className="muted">
                  Para ligar, saia da conta e entre pelo botão <strong>Entrar com Google</strong> ou <strong>Entrar com Microsoft</strong> usando o e-mail da
                  empresa. Isso comprova que o domínio é seu.
                </p>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
