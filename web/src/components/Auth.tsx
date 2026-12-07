import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type Me } from "../api";
import { InstallButton } from "../install/InstallApp";
import { Icon } from "../dohko/Icon";

const MESSAGES: Record<string, string> = {
  EMAIL_JA_CADASTRADO: "Este e-mail já tem conta. Entre com sua senha.",
  EMAIL_OU_SENHA_INVALIDOS: "E-mail ou senha incorretos.",
  SENHA_PROVISORIA_EXPIRADA: "Sua senha provisória expirou (vale 7 dias). Peça uma nova a quem te convidou.",
  ENTRADA_INVALIDA: "Confira os campos: e-mail válido e senha com pelo menos 8 caracteres.",
  CONVITE_JA_USADO: "Este convite já foi usado. Peça um novo link.",
  CONVITE_EXPIRADO: "Este convite expirou. Peça um novo link.",
  CONVITE_INVALIDO: "Convite inválido. Peça um novo link.",
  LINK_INVALIDO: "Este link de redefinição não é válido. Peça um novo.",
  LINK_JA_USADO: "Este link já foi usado. Se precisar, peça um novo.",
  LINK_EXPIRADO: "Este link expirou (vale 1 hora). Peça um novo.",
  USE_O_LOGIN_CORPORATIVO: "Sua empresa exige o login corporativo. Use o botão do Google ou da Microsoft acima.",
  EMAIL_NAO_VERIFICADO: "O provedor não confirmou seu e-mail. Use uma conta com e-mail verificado.",
  CONTA_PESSOAL_MICROSOFT: "Use sua conta de trabalho da Microsoft (Microsoft 365), não uma conta pessoal.",
  SESSAO_DE_LOGIN_EXPIRADA: "O login demorou demais ou foi interrompido. Tente de novo.",
  LOGIN_CANCELADO: "Login cancelado.",
  ACESSO_DESATIVADO: "Seu acesso foi desativado. Fale com o administrador da Dohko IA.",
  FALHA_NO_PROVEDOR: "Não foi possível falar com o provedor de login. Tente de novo.",
  PROVEDOR_NAO_CONFIGURADO: "Este login corporativo não está configurado neste servidor.",
};

export function Auth({ onAuth, invite, resetToken, ssoError }: { onAuth: (me: Me) => void; invite?: string | null; resetToken?: string | null; ssoError?: string | null }) {
  const [ssoProviders, setSsoProviders] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    api.ssoProviders().then(setSsoProviders).catch(() => {});
  }, []);
  const [mode, setMode] = useState<"login" | "signup" | "forgot" | "reset">(resetToken ? "reset" : "signup");
  const [forgotSent, setForgotSent] = useState(false);
  const [resetEmail, setResetEmail] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");

  useEffect(() => {
    if (!resetToken) return;
    api
      .resetInfo(resetToken)
      .then((r) => setResetEmail(r.email))
      .catch((e) => setError(e instanceof ApiError ? MESSAGES[e.code] ?? MESSAGES.LINK_INVALIDO : MESSAGES.LINK_INVALIDO));
  }, [resetToken]);
  const [inviteInfo, setInviteInfo] = useState<{ workspaceName: string; inviter: string } | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  useEffect(() => {
    if (!invite) return;
    api
      .invite(invite)
      .then(setInviteInfo)
      .catch((e) => setInviteError(e instanceof ApiError ? MESSAGES[e.code] ?? MESSAGES.CONVITE_INVALIDO : MESSAGES.CONVITE_INVALIDO));
  }, [invite]);
  const inviteToken = inviteInfo && invite ? invite : undefined;
  useEffect(() => {
    if (ssoError) setError(MESSAGES[ssoError] ?? "Não foi possível entrar com o login corporativo.");
  }, [ssoError]);
  const [form, setForm] = useState({ name: "", company: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "forgot") {
        await api.forgot(form.email);
        setForgotSent(true);
        return;
      }
      if (mode === "reset") {
        if (form.password !== confirm) {
          setError("As duas senhas não são iguais.");
          return;
        }
        onAuth(await api.resetPassword(resetToken!, form.password));
        return;
      }
      const me =
        mode === "signup"
          ? await api.signup({ name: form.name, email: form.email, password: form.password, company: form.company || undefined, inviteToken })
          : await api.login({ email: form.email, password: form.password, inviteToken });
      onAuth(me);
    } catch (err) {
      setError(err instanceof ApiError ? MESSAGES[err.code] ?? "Não foi possível continuar. Tente de novo." : "Sem conexão com o servidor.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="auth-hero">
        <div className="auth-logo">
          <img src="/dohko-logo.png" alt="Dohko Technology" />
        </div>
        <h1>
          A IA que trabalha
          <br />
          <em>do jeito brasileiro.</em>
        </h1>
        <ul className="auth-points">
          <li><Icon name="check-circle" /> <span>Vários modelos da Dohko IA Online em um só lugar, com o Dohko One escolhendo o melhor para cada pedido</span></li>
          <li><Icon name="check-circle" /> <span>Descreva um app e veja ele funcionando em segundos</span></li>
          <li><Icon name="check-circle" /> <span>Preço em reais e custo mostrado antes de cada pedido</span></li>
        </ul>
        <div className="auth-install">
          <InstallButton className="btn ghost" label="Instalar a Dohko IA no computador" />
        </div>
      </div>
      {mode === "forgot" || mode === "reset" ? (
        <form className="auth-card" onSubmit={submit}>
          {mode === "forgot" ? (
            forgotSent ? (
              <>
                <h2>Confira seu e-mail</h2>
                <p className="muted">
                  Se existir uma conta com <strong>{form.email}</strong>, enviamos um link para criar uma nova senha. Ele vale por 1 hora.
                </p>
                <p className="muted small">Não chegou? Veja a caixa de spam ou peça de novo em alguns minutos.</p>
              </>
            ) : (
              <>
                <h2>Esqueci minha senha</h2>
                <p className="muted small">Informe o e-mail da sua conta e enviaremos um link para criar uma nova senha.</p>
                <label>
                  E-mail
                  <input required type="email" value={form.email} onChange={set("email")} autoComplete="email" autoFocus />
                </label>
                {error && <div className="form-error">{error}</div>}
                <button className="btn primary block" disabled={busy}>{busy ? "Enviando…" : "Enviar link"}</button>
              </>
            )
          ) : (
            <>
              <h2>Criar nova senha</h2>
              {resetEmail && <p className="muted small">Conta: {resetEmail}</p>}
              {resetEmail && (
                <>
                  <label>
                    Nova senha
                    <input required type="password" minLength={8} value={form.password} onChange={set("password")} autoComplete="new-password" autoFocus />
                  </label>
                  <label>
                    Repita a nova senha
                    <input required type="password" minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
                  </label>
                </>
              )}
              {error && <div className="form-error">{error}</div>}
              {resetEmail && <button className="btn primary block" disabled={busy}>{busy ? "Salvando…" : "Salvar e entrar"}</button>}
              {!resetEmail && error && (
                <button type="button" className="btn ghost block" onClick={() => { setMode("forgot"); setError(null); history.replaceState(null, "", "/"); }}>
                  Pedir novo link
                </button>
              )}
            </>
          )}
          <button type="button" className="link" onClick={() => { setMode("login"); setError(null); setForgotSent(false); history.replaceState(null, "", "/"); }}>
            Voltar para o login
          </button>
        </form>
      ) : (
      <form className="auth-card" onSubmit={submit}>
        {inviteInfo && (
          <div className="invite-banner">
            <strong>{inviteInfo.inviter}</strong> convidou você para a equipe <strong>{inviteInfo.workspaceName}</strong> na Dohko IA.
            <span className="muted small"> Crie sua conta ou entre para aceitar.</span>
          </div>
        )}
        {inviteError && <div className="form-error">{inviteError}</div>}
        {ssoProviders.length > 0 && (
          <div className="sso-buttons">
            {ssoProviders.map((p) => (
              <a key={p.id} className="btn ghost block sso-btn" href={`/api/auth/sso/${p.id}/start${inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : ""}`}>
                <span className={`sso-logo ${p.id}`} aria-hidden /> Entrar com {p.label}
              </a>
            ))}
            <div className="divider"><span>ou com e-mail e senha</span></div>
          </div>
        )}
        <h2>{mode === "signup" ? (inviteInfo ? "Crie sua conta" : "Crie sua conta grátis") : "Entrar"}</h2>
        <p className="muted small">
          {mode === "signup" ? (inviteInfo ? "Você vai usar os créditos da equipe." : "5 créditos por dia para criar, sem cartão.") : "Bom te ver de novo."}
        </p>
        {mode === "signup" && (
          <label>
            Seu nome
            <input required minLength={2} value={form.name} onChange={set("name")} autoComplete="name" />
          </label>
        )}
        {mode === "signup" && !inviteInfo && (
          <label>
            <span>Empresa <span className="muted">(opcional)</span></span>
            <input value={form.company} onChange={set("company")} autoComplete="organization" />
          </label>
        )}
        <label>
          E-mail
          <input required type="email" value={form.email} onChange={set("email")} autoComplete="email" />
        </label>
        <label>
          Senha
          <input
            required
            type="password"
            minLength={mode === "signup" ? 8 : 1}
            value={form.password}
            onChange={set("password")}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
          />
        </label>
        {error && <div className="form-error">{error}</div>}
        <button className="btn primary block" disabled={busy}>
          {busy ? "Aguarde…" : mode === "signup" ? "Criar conta" : "Entrar"}
        </button>
        <button type="button" className="link" onClick={() => { setMode(mode === "signup" ? "login" : "signup"); setError(null); }}>
          {mode === "signup" ? "Já tenho conta" : "Criar uma conta"}
        </button>
        <button type="button" className="link small" onClick={() => { setMode("forgot"); setError(null); }}>
          Esqueci minha senha
        </button>
      </form>
      )}
    </div>
  );
}
