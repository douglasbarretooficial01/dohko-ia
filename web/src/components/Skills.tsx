import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Skill, type SkillInput, type SkillScope, type SkillsData } from "../api";
import { Icon, iconForEmoji } from "../dohko/Icon";

const SCOPE_LABEL: Record<SkillScope, string> = { chat: "Chat", build: "Construtor de apps", both: "Chat e construtor" };
const EMOJIS = ["✨", "💬", "📋", "📣", "🗣️", "📱", "♿", "✍️", "🛒", "🧾", "⚖️", "🎯"];
const EMPTY: SkillInput = { name: "", emoji: "✨", description: "", instructions: "", appliesTo: "both" };

const fits = (s: Skill, kind: "chat" | "build") => s.appliesTo === "both" || s.appliesTo === kind;

/**
 * Botão "Habilidades" do composer: liga e desliga instruções reutilizáveis nesta conversa.
 * A lista é salva no servidor (vale para as próximas mensagens, inclusive em outro aparelho).
 */
export function SkillsMenu({ convId, kind, skillIds, onChange }: { convId: string; kind: "chat" | "build"; skillIds: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<SkillsData | null>(null);
  const [manage, setManage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = () => api.skills().then(setData).catch(() => setError("Não foi possível carregar as habilidades."));
  useEffect(() => {
    if (open && !data) load();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const max = data?.maxActive ?? 5;
  const toggle = async (id: string) => {
    const next = skillIds.includes(id) ? skillIds.filter((x) => x !== id) : [...skillIds, id];
    if (next.length > max) return;
    setSaving(true);
    setError(null);
    try {
      onChange((await api.setConversationSkills(convId, next)).skillIds);
    } catch {
      setError("Não foi possível salvar. Tente de novo.");
    } finally {
      setSaving(false);
    }
  };

  const list = data ? [...data.custom, ...data.builtin].filter((s) => fits(s, kind)) : [];
  const count = skillIds.length;

  return (
    <div className="skills" ref={ref}>
      <button
        type="button"
        className={`web-btn ${count ? "on" : ""}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Habilidades: instruções que a Dohko segue nesta conversa (tom de voz, formato, regras do seu negócio)"
      >
        <Icon name="sparkles" size="sm" /> <span className="web-btn-label">Habilidades</span>
        {count > 0 && <span className="skills-count">{count}</span>}
      </button>
      {open && (
        <div className="skills-menu" role="dialog" aria-label="Habilidades desta conversa">
          <div className="skills-menu-head">
            <strong>Habilidades</strong>
            <span className="muted small">{count} de {max} ligadas</span>
          </div>
          {!data && !error && <div className="d-loading" />}
          {list.map((s) => {
            const on = skillIds.includes(s.id);
            return (
              <label key={s.id} className={`skill-item ${on ? "on" : ""}`} title={s.description}>
                <input type="checkbox" checked={on} disabled={saving || (!on && count >= max)} onChange={() => toggle(s.id)} />
                <span className="skill-icon"><Icon name={iconForEmoji(s.emoji, "sparkles")} /></span>
                <span className="skill-text">
                  <strong>{s.name}</strong>
                  <span className="muted small">{s.description || (s.builtin ? "Pronta da Dohko" : "Da sua empresa")}</span>
                </span>
                {!s.builtin && <span className="tag">empresa</span>}
              </label>
            );
          })}
          {data && list.length === 0 && <p className="muted small">Nenhuma habilidade para este tipo de conversa.</p>}
          {error && <div className="form-error">{error}</div>}
          <button className="link small" onClick={() => { setManage(true); setOpen(false); }}><Icon name="plus" size="sm" /> Criar e gerenciar habilidades</button>
        </div>
      )}
      {manage && (
        <SkillsModal
          onClose={() => setManage(false)}
          onChanged={() => {
            load();
          }}
        />
      )}
    </div>
  );
}

/** Habilidades da empresa: criar, editar e excluir. As prontas da Dohko só aparecem para consulta. */
export function SkillsModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<SkillsData | null>(null);
  const [editing, setEditing] = useState<Skill | "new" | null>(null);
  const [form, setForm] = useState<SkillInput>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = () => api.skills().then(setData);
  useEffect(() => {
    reload();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (s: Skill | "new", base?: Skill) => {
    setEditing(s);
    const src = s === "new" ? base : s;
    setForm(src ? { name: src.name, emoji: src.emoji, description: src.description, instructions: src.instructions, appliesTo: src.appliesTo } : EMPTY);
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (editing === "new") await api.createSkill(form);
      else if (editing) await api.updateSkill(editing.id, form);
      await reload();
      onChanged();
      setEditing(null);
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "LIMITE_DE_HABILIDADES"
          ? "Sua empresa já tem 50 habilidades. Exclua alguma antes de criar outra."
          : e instanceof ApiError && e.code === "ENTRADA_INVALIDA"
            ? "Preencha o nome (2+ letras) e as instruções (10+ caracteres)."
            : "Não foi possível salvar.",
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!editing || editing === "new") return;
    setBusy(true);
    try {
      await api.deleteSkill(editing.id);
      await reload();
      onChanged();
      setEditing(null);
    } catch {
      setError("Não foi possível excluir.");
    } finally {
      setBusy(false);
    }
  };

  const readOnly = editing !== null && editing !== "new" && (editing.builtin || !editing.canEdit);
  const set = (k: keyof SkillInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  const Card = ({ s }: { s: Skill }) => (
    <button className="expert-card tpl" onClick={() => edit(s)}>
      <div className="expert-top">
        <span className="expert-emoji"><Icon name={iconForEmoji(s.emoji, "sparkles")} size="md" /></span>
        <div>
          <strong>{s.name}</strong>
          <div className="muted small">{SCOPE_LABEL[s.appliesTo]}{s.createdByName ? ` · por ${s.createdByName}` : ""}</div>
        </div>
      </div>
      <p className="muted small">{s.description || "Sem descrição."}</p>
    </button>
  );

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal experts-modal" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={onClose} aria-label="Fechar" title="Fechar"><Icon name="x" size="md" /></button>
        {!editing ? (
          <>
            <h2>Habilidades</h2>
            <p className="muted">Instruções que a Dohko segue quando você liga a habilidade numa conversa: tom de voz, formato das respostas, regras do seu negócio. Toda a equipe pode usar as da empresa.</p>
            <h3 className="sub">Da sua empresa</h3>
            <div className="expert-grid">
              {data?.custom.map((s) => <Card key={s.id} s={s} />)}
              <button className="expert-card tpl blank" onClick={() => edit("new")}>
                <span className="expert-emoji"><Icon name="plus" size="md" /></span>
                <strong>Nova habilidade</strong>
              </button>
            </div>
            <h3 className="sub">Prontas da Dohko</h3>
            <div className="expert-grid">{data?.builtin.map((s) => <Card key={s.id} s={s} />)}</div>
          </>
        ) : (
          <>
            <button className="link small" onClick={() => setEditing(null)}><Icon name="chevron-left" size="sm" /> Voltar</button>
            <h2>{editing === "new" ? "Nova habilidade" : readOnly ? form.name : "Editar habilidade"}</h2>
            <div className="expert-form">
              <div className="row">
                <div className="emoji-field" role="group" aria-label="Ícone">
                  <span className="muted small">Ícone</span>
                  <div className="icon-pick">
                    {[...new Set([form.emoji, ...EMOJIS])].map((e) => (
                      <button key={e} type="button" aria-pressed={form.emoji === e} disabled={readOnly} aria-label="Ícone" onClick={() => setForm((f) => ({ ...f, emoji: e }))}>
                        <Icon name={iconForEmoji(e, "sparkles")} size="md" />
                      </button>
                    ))}
                  </div>
                </div>
                <label className="grow">
                  Nome
                  <input value={form.name} onChange={set("name")} placeholder="Ex.: Tom de voz da loja" disabled={readOnly} maxLength={60} />
                </label>
                <label>
                  Vale para
                  <select value={form.appliesTo} onChange={set("appliesTo")} disabled={readOnly}>
                    <option value="both">{SCOPE_LABEL.both}</option>
                    <option value="chat">{SCOPE_LABEL.chat}</option>
                    <option value="build">{SCOPE_LABEL.build}</option>
                  </select>
                </label>
              </div>
              <label>
                Descrição curta
                <input value={form.description} onChange={set("description")} placeholder="Para que serve esta habilidade" disabled={readOnly} maxLength={200} />
              </label>
              <label>
                Instruções
                <textarea
                  rows={9}
                  value={form.instructions}
                  onChange={set("instructions")}
                  disabled={readOnly}
                  maxLength={8000}
                  placeholder="Ex.: Sempre trate o cliente por 'você', cite o prazo de entrega de 3 dias úteis e termine oferecendo o catálogo…"
                />
              </label>
              {error && <div className="form-error">{error}</div>}
              <div className="form-actions">
                {editing !== "new" && editing.builtin && (
                  <button className="btn ghost" onClick={() => edit("new", editing)}><Icon name="copy" size="sm" /> Criar uma cópia para editar</button>
                )}
                <div className="spacer" />
                {editing !== "new" && !readOnly && <button className="link danger" disabled={busy} onClick={remove}>Excluir</button>}
                {!readOnly && (
                  <button className="btn gold" disabled={busy} onClick={save}>
                    {busy ? "Salvando…" : editing === "new" ? "Criar habilidade" : "Salvar"}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
