import { useEffect, useRef, useState } from "react";
import { api, ApiError, fmt, type ExpertDetail, type ExpertInput, type ExpertSummary, type ExpertTemplate } from "../api";
import type { ModelsData } from "../App";
import { Icon, iconForEmoji } from "../dohko/Icon";

const EMPTY: ExpertInput = { name: "", emoji: "🤖", description: "", instructions: "", model: "auto" };
const EMOJIS = ["🤖", "📊", "✍️", "💬", "📱", "⚖️", "🧾", "🏥", "🏠", "🛒", "🎓", "🔧"];
const ICON_NAMES: Record<string, string> = { "🤖": "Assistente", "📊": "Relatórios", "✍️": "Textos", "💬": "Atendimento", "📱": "Redes sociais", "⚖️": "Jurídico", "🧾": "Financeiro", "🏥": "Saúde", "🏠": "Imóveis", "🛒": "Vendas", "🎓": "Ensino", "🔧": "Suporte técnico" };

interface Props {
  models: ModelsData;
  initialId?: string | null;
  onClose: () => void;
  onChanged: () => void;
  onStart: (expertId: string) => void;
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const FILE_ERRORS: Record<string, string> = {
  ARQUIVO_MAIOR_QUE_25MB: "passa de 25 MB (divida o arquivo ou salve só as páginas necessárias)",
  LIMITE_DE_20_ARQUIVOS: "o especialista já tem 20 arquivos (remova algum antes)",
  BASE_ACEITA_SO_DOCUMENTOS: "a base aceita só documentos (PDF, DOCX, XLSX, CSV, TXT, MD)",
  PDF_ILEGIVEL: "PDF ilegível",
  PDF_SEM_TEXTO: "o PDF não tem texto (provavelmente escaneado); exporte com texto ou use OCR",
  DOCX_ILEGIVEL: "arquivo Word ilegível",
  XLSX_ILEGIVEL: "planilha ilegível",
  PLANILHA_VAZIA: "a planilha está vazia",
  ARQUIVO_NAO_E_TEXTO: "o arquivo não é texto",
  FORMATO_NAO_SUPORTADO: "formato não suportado (use PDF, DOCX, XLSX, CSV, TXT ou MD)",
  ARQUIVO_AUSENTE: "arquivo vazio",
};
const fileError = (e: unknown) => {
  if (!(e instanceof ApiError)) return "não foi possível enviar";
  return FILE_ERRORS[e.code.split(" ")[0]] ?? (e.status === 413 ? FILE_ERRORS.ARQUIVO_MAIOR_QUE_25MB : "não foi possível enviar");
};

export function ExpertsModal({ models, initialId, onClose, onChanged, onStart }: Props) {
  const [list, setList] = useState<ExpertSummary[]>([]);
  const [templates, setTemplates] = useState<ExpertTemplate[]>([]);
  const [editing, setEditing] = useState<ExpertDetail | "new" | null>(null);
  const [form, setForm] = useState<ExpertInput>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = () => api.experts().then(setList);
  useEffect(() => {
    reload();
    api.expertTemplates().then(setTemplates);
    if (initialId) open(initialId);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async (id: string) => {
    const e = await api.expert(id);
    setEditing(e);
    setForm({ name: e.name, emoji: e.emoji, description: e.description, instructions: e.instructions, model: e.model });
    setError(null);
  };

  const startNew = (tpl?: ExpertTemplate) => {
    setEditing("new");
    setForm(tpl ? { name: tpl.name, emoji: tpl.emoji, description: tpl.description, instructions: tpl.instructions, model: "auto" } : EMPTY);
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      if (editing === "new") {
        const { id } = await api.createExpert(form);
        await open(id);
      } else if (editing) {
        await api.updateExpert(editing.id, form);
        await open(editing.id);
        setSaved("Alterações salvas.");
        setTimeout(() => setSaved(null), 4000);
      }
      await reload();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "ENTRADA_INVALIDA" ? "Preencha o nome (2+ letras) e as instruções (10+ caracteres)." : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!editing || editing === "new") return;
    setBusy(true);
    await api.deleteExpert(editing.id);
    setEditing(null);
    await reload();
    onChanged();
    setBusy(false);
  };

  const upload = async (files: FileList) => {
    if (!editing || editing === "new") return;
    setBusy(true);
    setError(null);
    setSaved(null);
    let ok = 0;
    const failed: string[] = [];
    for (const f of Array.from(files)) {
      if (f.size > MAX_UPLOAD_BYTES) {
        failed.push(`"${f.name}": ${FILE_ERRORS.ARQUIVO_MAIOR_QUE_25MB}`);
        continue;
      }
      try {
        await api.uploadExpertFile(editing.id, f);
        ok++;
      } catch (e) {
        failed.push(`"${f.name}": ${fileError(e)}`);
      }
    }
    if (fileRef.current) fileRef.current.value = ""; // permite escolher o mesmo arquivo de novo
    await open(editing.id);
    await reload();
    if (failed.length) setError(`Não salvo${failed.length > 1 ? "s" : ""}: ${failed.join(" · ")}`);
    if (ok) {
      setSaved(ok === 1 ? "Arquivo salvo na base de conhecimento." : `${ok} arquivos salvos na base de conhecimento.`);
      setTimeout(() => setSaved(null), 4000);
    }
    setBusy(false);
  };

  const set = (k: keyof ExpertInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setSaved(null);
    setForm({ ...form, [k]: e.target.value });
  };
  const readOnly = editing !== null && editing !== "new" && !editing.canEdit;

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal experts-modal" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={onClose} aria-label="Fechar" title="Fechar"><Icon name="x" size="md" /></button>
        {!editing ? (
          <>
            <h2>Especialistas</h2>
            <p className="muted">Assistentes com instruções e documentos da sua empresa. Toda a equipe pode usar.</p>
            {list.length > 0 && (
              <div className="expert-grid">
                {list.map((e) => (
                  <div key={e.id} className="expert-card">
                    <div className="expert-top">
                      <span className="expert-emoji"><Icon name={iconForEmoji(e.emoji)} size="md" /></span>
                      <div>
                        <strong>{e.name}</strong>
                        <div className="muted small">{e.files} arquivo{e.files === 1 ? "" : "s"} · por {e.created_by_name}</div>
                      </div>
                    </div>
                    <p className="muted small">{e.description || "Sem descrição."}</p>
                    <div className="expert-actions">
                      <button className="btn primary sm" onClick={() => onStart(e.id)}>Conversar</button>
                      <button className="btn ghost sm" onClick={() => open(e.id)}>Ver / editar</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <h3 className="sub">Criar a partir de um modelo</h3>
            <div className="expert-grid">
              {templates.map((t) => (
                <button key={t.key} className="expert-card tpl" onClick={() => startNew(t)}>
                  <div className="expert-top">
                    <span className="expert-emoji"><Icon name={iconForEmoji(t.emoji)} size="md" /></span>
                    <strong>{t.name}</strong>
                  </div>
                  <p className="muted small">{t.description}</p>
                </button>
              ))}
              <button className="expert-card tpl blank" onClick={() => startNew()}>
                <span className="expert-emoji"><Icon name="plus" size="md" /></span>
                <strong>Em branco</strong>
              </button>
            </div>
          </>
        ) : (
          <>
            <button className="link small" onClick={() => setEditing(null)}><Icon name="chevron-left" size="sm" /> Voltar</button>
            <h2>{editing === "new" ? "Novo especialista" : readOnly ? form.name : "Editar especialista"}</h2>
            <div className="expert-form">
              <div className="row">
                <div className="emoji-field" role="group" aria-label="Ícone">
                  <span className="muted small">Ícone</span>
                  {/* o banco guarda o emoji (dado antigo); a tela mostra o ícone equivalente do kit */}
                  <div className="icon-pick">
                    {[...new Set([form.emoji, ...EMOJIS])].map((e) => (
                      <button key={e} type="button" aria-pressed={form.emoji === e} disabled={readOnly} title={ICON_NAMES[e] ?? "Ícone"} aria-label={ICON_NAMES[e] ?? "Ícone"} onClick={() => { setSaved(null); setForm((f) => ({ ...f, emoji: e })); }}>
                        <Icon name={iconForEmoji(e)} size="md" />
                      </button>
                    ))}
                  </div>
                </div>
                <label className="grow">
                  Nome
                  <input value={form.name} onChange={set("name")} placeholder="Ex.: Atendimento da Clínica" disabled={readOnly} />
                </label>
                <label>
                  Modelo padrão
                  <select value={form.model} onChange={set("model")} disabled={readOnly}>
                    <option value="auto">Dohko One (automático)</option>
                    {models.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                </label>
              </div>
              <label>
                Descrição curta
                <input value={form.description} onChange={set("description")} placeholder="Para que serve este especialista" disabled={readOnly} />
              </label>
              <label>
                Instruções
                <textarea
                  rows={9}
                  value={form.instructions}
                  onChange={set("instructions")}
                  disabled={readOnly}
                  placeholder="Quem ele é, como deve responder, o que nunca deve fazer, tom de voz…"
                />
              </label>

              {editing !== "new" && (
                <div className="knowledge">
                  <div className="knowledge-head">
                    <strong>Base de conhecimento</strong>
                    <span className="muted small">
                      {fmt(editing.knowledgeChars, 0)} de {fmt(editing.knowledgeLimit, 0)} caracteres
                    </span>
                    <div className="spacer" />
                    {!readOnly && (
                      <button className="btn ghost sm" disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="plus" size="sm" /> Adicionar arquivos</button>
                    )}
                    <input ref={fileRef} type="file" multiple hidden accept=".pdf,.docx,.xlsx,.csv,.txt,.md,.json" onChange={(e) => e.target.files && upload(e.target.files)} />
                  </div>
                  <div className="meter"><i style={{ width: `${Math.min(100, (editing.knowledgeChars / editing.knowledgeLimit) * 100)}%` }} /></div>
                  <p className="muted small">Os arquivos ficam salvos assim que são adicionados (até 25 MB cada, no máximo 20); o botão Salvar grava nome, descrição, instruções e modelo.</p>
                  {editing.files.length === 0 && <p className="muted small">Adicione catálogos, tabelas de preço, políticas, FAQs, contratos-modelo… O especialista usa esses documentos para responder.</p>}
                  {editing.files.map((f) => (
                    <div key={f.id} className="kfile">
                      <span><Icon name="file-text" size="sm" /> {f.name}</span>
                      <span className="muted small">{fmt(f.chars, 0)} caracteres{f.truncated ? " · cortado" : ""}</span>
                      {!readOnly && (
                        <button className="chip-x" onClick={async () => { await api.deleteExpertFile(editing.id, f.id); open(editing.id); reload(); }} aria-label="Remover" title="Remover"><Icon name="x" size="sm" /></button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {error && <div className="form-error">{error}</div>}
              {saved && <div className="form-ok" role="status"><Icon name="check-circle" /> {saved}</div>}
              <div className="form-actions">
                {editing !== "new" && <button className="btn primary" onClick={() => onStart(editing.id)}>Conversar com ele</button>}
                <div className="spacer" />
                {editing !== "new" && !readOnly && <button className="link danger" disabled={busy} onClick={remove}>Excluir</button>}
                {!readOnly && (
                  <button className="btn gold" disabled={busy} onClick={save}>
                    {busy ? "Salvando…" : editing === "new" ? "Criar especialista" : saved === "Alterações salvas." ? <><Icon name="check" size="sm" /> Salvo</> : "Salvar"}
                  </button>
                )}
              </div>
              {editing === "new" && <p className="muted small">Depois de criar, você poderá adicionar os documentos da base de conhecimento.</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
