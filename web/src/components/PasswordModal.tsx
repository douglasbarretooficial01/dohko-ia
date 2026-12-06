import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { Icon } from "../dohko/Icon";

const MESSAGES: Record<string, string> = {
  SENHA_ATUAL_INCORRETA: "A senha atual não confere. Se não lembra dela, saia e use \"Esqueci minha senha\" na tela de login.",
  SENHA_IGUAL_A_ATUAL: "A nova senha precisa ser diferente da atual.",
  USE_O_LOGIN_CORPORATIVO: "Sua empresa usa o login corporativo (Google ou Microsoft). A senha é trocada por lá.",
  ENTRADA_INVALIDA: "A nova senha precisa ter pelo menos 8 caracteres.",
  SESSAO_INVALIDA: "Sua sessão expirou. Entre de novo para trocar a senha.",
};

export function PasswordModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError("As duas senhas novas não são iguais.");
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? MESSAGES[err.code] ?? "Não foi possível trocar a senha. Tente de novo." : "Sem conexão com o servidor.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal password-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <button type="button" className="modal-x" onClick={onClose} aria-label="Fechar" title="Fechar"><Icon name="x" size="md" /></button>
        <h2>Trocar senha</h2>
        <p className="muted small" style={{ margin: 0 }}>Depois da troca, outros aparelhos conectados à sua conta vão pedir login de novo.</p>
        <label>
          Senha atual
          <input required type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus />
        </label>
        <label>
          Nova senha
          <input required type="password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </label>
        <label>
          Repita a nova senha
          <input required type="password" minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </label>
        {error && <div className="form-error">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? "Salvando…" : "Salvar nova senha"}</button>
      </form>
    </div>
  );
}
