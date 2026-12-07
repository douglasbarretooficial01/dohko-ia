import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type Collaborator, type CollaboratorRole } from "../api";
import { Icon } from "../dohko/Icon";

const ROLES: Record<CollaboratorRole, string> = {
  collaborator: "Colaborador",
  admin: "Administrador",
};
const ROLE_HINT: Record<CollaboratorRole, string> = {
  collaborator: "usa a Dohko IA no seu workspace",
  admin: "também vê este painel (margem, custos e status)",
};

const ERRORS: Record<string, string> = {
  ENTRADA_INVALIDA: "Confira os campos: nome com 2 letras ou mais e e-mail válido.",
  SOMENTE_SUPERADMIN: "Só o superadmin gerencia colaboradores.",
  NAO_PODE_ALTERAR_SUPERADMIN: "Este e-mail é de um superadmin: o acesso dele é definido no servidor.",
  USE_O_LOGIN_CORPORATIVO: "Este domínio exige login corporativo: a pessoa entra pelo botão do Google ou da Microsoft.",
  EMAIL_JA_CADASTRADO: "Este e-mail acabou de ser cadastrado. Atualize a lista.",
  PESSOA_JA_CRIOU_A_SENHA: "A pessoa já criou a própria senha. Se esqueceu, ela usa “Esqueci minha senha”.",
  COLABORADOR_NAO_ENCONTRADO: "Colaborador não encontrado. Atualize a lista.",
};
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? ERRORS[e.code] ?? fallback : "Sem conexão. Tente de novo.");

function accessMessage(r: { name: string; email: string; password?: string; expiresAt?: string }, origin = location.origin) {
  const first = r.name.split(" ")[0];
  if (!r.password) return `Olá, ${first}! Liberei seu acesso à Dohko IA. Entre em ${origin} com o seu e-mail (${r.email}) e a senha que você já usa.`;
  const until = r.expiresAt ? new Date(r.expiresAt).toLocaleDateString("pt-BR") : "";
  return [
    `Olá, ${first}! Liberei seu acesso à Dohko IA.`,
    ``,
    `Acesse: ${origin}`,
    `E-mail: ${r.email}`,
    `Senha provisória: ${r.password}`,
    ``,
    `No primeiro acesso você vai criar a sua própria senha.${until ? ` A senha provisória vale até ${until}.` : ""}`,
  ].join("\n");
}

type Shown = { name: string; email: string; password?: string; expiresAt?: string };

/** Painel → Colaboradores (só superadmin): cria acessos, troca o papel e desativa/reativa, sem mexer no servidor. */
export function Collaborators() {
  const [list, setList] = useState<Collaborator[] | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<CollaboratorRole>("collaborator");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () =>
    api
      .collaborators()
      .then((r) => setList(r.collaborators))
      .catch((e) => setError(errorText(e, "Não foi possível carregar os colaboradores.")));
  useEffect(() => {
    load();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api.addCollaborator({ name: name.trim(), email: email.trim(), role });
      setShown(r);
      setName("");
      setEmail("");
      await load();
    } catch (e) {
      setError(errorText(e, "Não foi possível criar o acesso agora."));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e, "Não foi possível salvar."));
    }
  };

  const newPassword = (c: Collaborator) =>
    act(async () => {
      const r = await api.collaboratorTempPassword(c.id);
      setShown({ name: c.name, email: r.email, password: r.password, expiresAt: r.expiresAt });
    });

  const copy = async () => {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(accessMessage(shown));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* sem permissão de área de transferência: a senha continua na tela */
    }
  };

  return (
    <section className="admin-card">
      <h3><Icon name="users" /> Colaboradores</h3>
      <p className="muted small">
        Crie o acesso de quem trabalha com você. A Dohko gera uma senha provisória (vale 7 dias) e, no primeiro acesso, a pessoa cria a própria senha.
        A conta entra no workspace em que você está agora.
      </p>
      {error && <div className="notice error small"><span>{error}</span></div>}

      {shown && (
        <div className="invite-box">
          <div className="notice warn small">
            {shown.password ? "A senha aparece só agora: copie e envie antes de sair daqui." : "A pessoa já tinha conta: ela entra com a senha que já usa."}
          </div>
          <div>
            <strong>{shown.name}</strong> <span className="muted small">{shown.email}</span>
            {shown.password && <div>Senha provisória: <code className="temp-pass">{shown.password}</code></div>}
          </div>
          <div className="row-actions">
            <button className="btn gold sm" onClick={copy}>{copied ? <><Icon name="check" size="sm" /> Copiado</> : "Copiar mensagem"}</button>
            <button className="link small" onClick={() => setShown(null)}>Fechar</button>
          </div>
        </div>
      )}

      <form className="row-actions" onSubmit={submit} style={{ flexWrap: "wrap" }}>
        <input placeholder="Nome" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} autoComplete="off" />
        <input type="email" placeholder="e-mail" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />
        <select value={role} onChange={(e) => setRole(e.target.value as CollaboratorRole)} title={ROLE_HINT[role]}>
          <option value="collaborator">{ROLES.collaborator}</option>
          <option value="admin">{ROLES.admin}</option>
        </select>
        <button className="btn gold sm" disabled={busy}>{busy ? "Criando…" : "Criar acesso"}</button>
      </form>
      <div className="muted small">{ROLES[role]}: {ROLE_HINT[role]}.</div>

      <table className="table people-results">
        <thead>
          <tr><th>Pessoa</th><th>Papel</th><th>Situação</th><th /></tr>
        </thead>
        <tbody>
          {list?.map((c) => (
            <tr key={c.id}>
              <td><strong>{c.name}</strong><div className="muted small">{c.email}</div></td>
              <td>
                <select value={c.role} disabled={!!c.disabled_at} onChange={(e) => act(() => api.updateCollaborator(c.id, { role: e.target.value as CollaboratorRole }))}>
                  <option value="collaborator">{ROLES.collaborator}</option>
                  <option value="admin">{ROLES.admin}</option>
                </select>
              </td>
              <td className="small">
                {c.disabled_at ? <span className="tag">Desativado</span> : c.pending ? <span className="tag gold">Aguardando 1º acesso</span> : <span className="ok-text">Ativo</span>}
              </td>
              <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                {c.pending && !c.disabled_at && <button className="btn ghost sm" onClick={() => newPassword(c)}>Nova senha provisória</button>}{" "}
                {c.disabled_at ? (
                  <button className="btn ghost sm" onClick={() => act(() => api.updateCollaborator(c.id, { active: true }))}>Reativar</button>
                ) : (
                  <button className="btn ghost sm" onClick={() => act(() => api.updateCollaborator(c.id, { active: false }))}>Desativar</button>
                )}
              </td>
            </tr>
          ))}
          {list && list.length === 0 && <tr><td colSpan={4} className="muted">Nenhum colaborador ainda.</td></tr>}
          {!list && <tr><td colSpan={4} className="muted">Carregando…</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
