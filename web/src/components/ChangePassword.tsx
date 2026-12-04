import { useState, type FormEvent } from "react";
import { api, ApiError, type Me } from "../api";

const MESSAGES: Record<string, string> = {
  SENHA_ATUAL_INCORRETA: "A senha provisória não confere. Copie de novo a que você recebeu.",
  SENHA_IGUAL_A_ATUAL: "Escolha uma senha diferente da provisória.",
  ENTRADA_INVALIDA: "A nova senha precisa de pelo menos 8 caracteres.",
};

/** Primeiro acesso de quem recebeu senha provisória: obrigatório criar a própria senha antes de usar a Dohko. */
export function ChangePassword({ me, onDone, onLogout }: { me: Me; onDone: (me: Me) => void; onLogout: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) return setError("A nova senha precisa de pelo menos 8 caracteres.");
    if (password !== confirm) return setError("As duas senhas novas não são iguais.");
    setBusy(true);
    try {
      onDone(await api.changePassword(current.trim(), password));
    } catch (err) {
      setError(err instanceof ApiError ? MESSAGES[err.code] ?? "Não foi possível trocar a senha. Tente de novo." : "Sem conexão. Tente de novo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth single">
      <form className="auth-card" onSubmit={submit}>
        <img src="/dohko-logo.png" alt="Dohko Technology" style={{ height: 36, justifySelf: "start" }} />
        <h2>Crie sua senha</h2>
        <p className="muted small">
          Olá, {me.user.name.split(" ")[0]}! Você entrou na equipe <strong>{me.workspace.name}</strong> com uma senha provisória. Para continuar,
          crie a sua: só você vai saber.
        </p>
        <label>
          Senha provisória (a que você recebeu)
          <input required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" spellCheck={false} />
        </label>
        <label>
          Nova senha
          <input required type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
        <label>
          Repita a nova senha
          <input required type="password" minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </label>
        <p className="muted small">Use pelo menos 8 caracteres. Uma frase curta é fácil de lembrar e difícil de adivinhar.</p>
        {error && <div className="form-error">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? "Salvando…" : "Criar senha e entrar"}</button>
        <button type="button" className="link" onClick={onLogout}>Sair</button>
      </form>
    </div>
  );
}
