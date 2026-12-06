import { useState } from "react";
import { api, ApiError, type PersonResult } from "../api";
import { Icon } from "../dohko/Icon";

/** Lê "Nome, e-mail" (ou "Nome; e-mail", "Nome <e-mail>", tabulação do Excel), uma pessoa por linha. */
export function parsePeople(text: string) {
  const people: { name: string; email: string }[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const email = line.match(/[^\s<>,;"]+@[^\s<>,;"]+\.[^\s<>,;"]+/)?.[0];
    const name = email ? line.replace(email, "").replace(/[<>,;\t"]/g, " ").replace(/\s+/g, " ").trim() : "";
    if (email && name.length >= 2) people.push({ name, email: email.toLowerCase() });
    else invalid.push(line);
  }
  return { people, invalid };
}

export function inviteMessage(r: { name: string; email: string; password?: string; expiresAt?: string }, workspace: string, origin = location.origin) {
  const first = r.name.split(" ")[0];
  if (!r.password) return `Olá, ${first}! Adicionei você à equipe ${workspace} na Dohko IA. Entre em ${origin} com o seu e-mail (${r.email}) e a senha que você já usa.`;
  const until = r.expiresAt ? new Date(r.expiresAt).toLocaleDateString("pt-BR") : "";
  return [
    `Olá, ${first}! Você foi convidado(a) para a equipe ${workspace} na Dohko IA.`,
    ``,
    `Acesse: ${origin}`,
    `E-mail: ${r.email}`,
    `Senha provisória: ${r.password}`,
    ``,
    `No primeiro acesso você vai criar a sua própria senha.${until ? ` A senha provisória vale até ${until}.` : ""}`,
  ].join("\n");
}

const STATUS: Record<PersonResult["status"], string> = {
  criado: "Conta criada",
  adicionado: "Já tinha conta: adicionado à equipe",
  ja_e_membro: "Já está na equipe",
  use_login_corporativo: "Usa login corporativo: mande o link de convite",
  repetido: "Repetido na lista",
};

const ERRORS: Record<string, string> = {
  LIMITE_DIARIO_DE_CADASTROS: "Limite de 200 cadastros por dia atingido. Tente amanhã.",
  ENTRADA_INVALIDA: "Confira a lista: cada linha precisa de nome (2 letras ou mais) e e-mail válido. Máximo de 50 por vez.",
  SOMENTE_DONO: "Só o dono do workspace cadastra pessoas.",
};

async function copyText(t: string) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    return false;
  }
}

export function AddPeople({ workspace, onAdded }: { workspace: string; onAdded: () => void }) {
  const [text, setText] = useState("");
  const [role, setRole] = useState<"member" | "owner">("member");
  const [results, setResults] = useState<PersonResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const parsed = parsePeople(text);

  const submit = async () => {
    setError(null);
    if (!parsed.people.length) return setError("Escreva pelo menos uma pessoa: Nome, e-mail.");
    setBusy(true);
    try {
      const r = await api.addPeople(parsed.people, role);
      setResults(r.results);
      setText("");
      onAdded();
    } catch (e) {
      setError(e instanceof ApiError ? ERRORS[e.code] ?? "Não foi possível cadastrar agora." : "Sem conexão. Tente de novo.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (key: string, t: string) => {
    if (await copyText(t)) {
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    }
  };
  const shareable = (results ?? []).filter((r) => r.status === "criado" || r.status === "adicionado");

  return (
    <div className="invite-box people-box">
      <div>
        <strong>Cadastrar participantes com senha provisória</strong>
        <div className="muted small">
          Uma pessoa por linha: <code>Nome, e-mail</code>. Pode colar do Excel. A Dohko gera uma senha forte para cada um; no primeiro acesso a pessoa cria a própria senha. A provisória vale 7 dias.
        </div>
      </div>

      {results ? (
        <>
          <div className="notice warn small">As senhas aparecem só agora: copie e envie antes de fechar esta janela. Se perder, gere uma nova na lista de membros.</div>
          <table className="table people-results">
            <thead>
              <tr>
                <th>Pessoa</th>
                <th>Senha provisória</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.email}>
                  <td>
                    <strong>{r.name}</strong>
                    <div className="muted small">{r.email}</div>
                    <div className={`small ${r.status === "criado" || r.status === "adicionado" ? "ok-text" : "muted"}`}>{STATUS[r.status]}</div>
                  </td>
                  <td>{r.password ? <code className="temp-pass">{r.password}</code> : <span className="muted small">—</span>}</td>
                  <td style={{ textAlign: "right" }}>
                    {(r.status === "criado" || r.status === "adicionado") && (
                      <button className="btn ghost sm" onClick={() => copy(r.email, inviteMessage(r, workspace))}>
                        {copied === r.email ? <><Icon name="check" size="sm" /> Copiado</> : "Copiar mensagem"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row-actions">
            {shareable.length > 1 && (
              <button className="btn gold sm" onClick={() => copy("all", shareable.map((r) => inviteMessage(r, workspace)).join("\n\n—\n\n"))}>
                {copied === "all" ? <><Icon name="check" size="sm" /> Copiado</> : `Copiar as ${shareable.length} mensagens`}
              </button>
            )}
            <button className="link small" onClick={() => setResults(null)}>Cadastrar mais pessoas</button>
          </div>
        </>
      ) : (
        <>
          <textarea
            className="people-input"
            rows={4}
            placeholder={"Maria Souza, maria@empresa.com.br\nJoão Lima, joao@empresa.com.br"}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row-actions">
            <select value={role} onChange={(e) => setRole(e.target.value as "member" | "owner")}>
              <option value="member">Como membro</option>
              <option value="owner">Como dono (administra a equipe)</option>
            </select>
            <span className="muted small">
              {parsed.people.length ? `${parsed.people.length} pessoa(s)` : ""}
              {parsed.invalid.length ? ` · ${parsed.invalid.length} linha(s) sem nome ou e-mail serão ignoradas` : ""}
            </span>
            <div className="spacer" />
            <button className="btn gold" disabled={busy || !parsed.people.length} onClick={submit}>
              {busy ? "Gerando…" : "Gerar senhas"}
            </button>
          </div>
          {error && <div className="form-error">{error}</div>}
        </>
      )}
    </div>
  );
}
