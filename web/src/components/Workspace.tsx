import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { api, ApiError, fmt, sendAutofix, sendMessage, type AppTemplate, type PreviewError, type Balance, type Conversation, type Message, type Published, type UploadedFile, type HostingInfo } from "../api";
import { WebSearchToggle, MessageSources, useWebSearchMode } from "./WebSearch";
import { SkillsMenu } from "./Skills";
import type { PaidAction } from "./ExportMenu";
import { GeneratedImages, ImageOptions, ImageToggle, imageChoiceFor, useImagePrefs } from "./ImageGen";
import type { ModelsData } from "../App";
import { Markdown } from "./Markdown";
import { ModelPicker } from "./ModelPicker";
import { Preview } from "./Preview";
import { takeConversation } from "../ui/prefetch";
import { Segmented } from "../ui/Segmented";
import { Icon, iconForEmoji } from "../dohko/Icon";

interface Props {
  convId: string;
  /** false quando a conversa está aberta em segundo plano (Dohko UI mantém viva para troca instantânea) */
  active?: boolean;
  models: ModelsData;
  onBalance: (b: Balance) => void;
  onTitle: (t: string) => void;
  onActivity: () => void;
  onNeedCredits: () => void;
  /** a conversa não existe mais (apagada, outro workspace, link velho) */
  onMissing?: () => void;
}

type PendingFile = (UploadedFile & { uploading?: false }) | { id: string; name: string; kind: "text" | "image"; uploading: true; preview?: string };

const ACCEPT = ".pdf,.docx,.xlsx,.csv,.tsv,.txt,.md,.json,.xml,.html,.png,.jpg,.jpeg,.webp,.gif";
const MAX_FILES = 5;
const UPLOAD_ERRORS: Record<string, string> = {
  ARQUIVO_MAIOR_QUE_25MB: "passa de 25 MB",
  IMAGEM_MAIOR_QUE_5MB: "imagem passa de 5 MB mesmo reduzida",
  PDF_ILEGIVEL: "PDF ilegível ou protegido por senha",
  PDF_SEM_TEXTO: "o PDF não tem texto (provavelmente escaneado); envie as páginas como imagem",
  DOCX_ILEGIVEL: "arquivo Word ilegível",
  XLSX_ILEGIVEL: "planilha ilegível",
  PLANILHA_VAZIA: "a planilha está vazia",
  ARQUIVO_NAO_E_TEXTO: "o arquivo não é texto",
  ARQUIVO_AUSENTE: "o arquivo não chegou; tente de novo",
  FORMATO_DE_IMAGEM_NAO_SUPORTADO: "formato de imagem não suportado (use PNG, JPG, WEBP ou GIF)",
  FORMATO_NAO_SUPORTADO: "formato não suportado (use PDF, Word, Excel, CSV, texto ou imagem)",
};

interface LiveMessage extends Message {
  streaming?: boolean;
  modelLabel?: string;
  reason?: string;
  privacy?: boolean;
  webSearch?: boolean;
  /** a resposta é uma imagem sendo gerada */
  image?: boolean;
}

const CHAT_SUGGESTIONS = [
  "Monte um plano de conteúdo de 30 dias para o Instagram de uma clínica odontológica",
  "Escreva uma mensagem de cobrança educada para enviar no WhatsApp",
  "Explique a diferença entre MEI, Simples Nacional e Lucro Presumido",
  "Crie um roteiro de vendas para uma ligação de prospecção B2B",
  "Crie uma imagem de um hambúrguer artesanal para o Instagram da minha lanchonete",
];
const BUILD_SUGGESTIONS = [
  "Um controle de fluxo de caixa com entradas, saídas e gráfico do mês",
  "Uma página de agendamento para um salão de beleza com horários disponíveis",
  "Um catálogo de produtos com carrinho que envia o pedido pelo WhatsApp",
  "Uma calculadora de preço de venda com custos, impostos e margem",
];

export function Workspace({ convId, active = true, models, onBalance, onTitle, onActivity, onNeedCredits, onMissing }: Props) {
  const [conv, setConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [input, setInput] = useState("");
  const [savedModel, setModel] = useState(() => localStorageGet("dohko:model") ?? "auto");
  // modelo salvo que não existe mais no catálogo atual (ex.: trocou de provedor de IA) volta para o Dohko One
  const model = savedModel === "auto" || models.models.some((x) => x.id === savedModel) ? savedModel : "auto";
  const [busy, setBusy] = useState(false);
  const [webMode, setWebMode] = useWebSearchMode();
  const isBuildConv = conv?.kind === "build"; // construtor de apps não pesquisa na web
  const [imagePrefs, setImagePrefs] = useImagePrefs();
  // construtor de apps não gera imagens; servidor sem catálogo de imagens também não
  const imageChoice = imageChoiceFor(isBuildConv ? { ...imagePrefs, image: "off" } : imagePrefs, models.images);
  const [estimate, setEstimate] = useState<{ label: string; expected: number; reason: string; webSearch: boolean; image: boolean } | null>(null);
  const [notice, setNotice] = useState<{ kind: "credits" | "error" | "warn"; text: string } | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [published, setPublished] = useState<Published | null>(null);
  const [skillIds, setSkillIds] = useState<string[]>([]);
  // download pago do código: preço por versão e a versão já liberada (pagar libera baixar e ver o código dela)
  const [download, setDownload] = useState<PaidAction>({ price: 0, unlockedVersion: 0 });
  // envio ao GitHub: mesmo esquema do download (pago por versão)
  const [github, setGithub] = useState<PaidAction & { lastRepo: string | null }>({ price: 0, unlockedVersion: 0, lastRepo: null });
  const [hosting, setHosting] = useState<HostingInfo | null>(null);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  // celular: chat e prévia viram abas (no computador ficam lado a lado)
  const [pane, setPane] = useState<"chat" | "preview">("chat");
  const [unseenVersion, setUnseenVersion] = useState(false);
  const [templates, setTemplates] = useState<AppTemplate[]>([]);
  const [applying, setApplying] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  // versões que já pediram correção automática nesta tela (o servidor também limita a 1 por versão)
  const fixedRef = useRef(new Set<number>());
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Trava síncrona contra envio duplo (Enter duas vezes antes de `busy` atualizar). */
  const sendingRef = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let live = true;
    takeConversation(convId)
      .then((c) => {
        if (!live) return;
        setConv(c);
        setMessages(c.messages);
        setHtml(c.artifactHtml);
        setVersion(c.artifactVersion);
        if (c.autofixUsed) fixedRef.current.add(c.artifactVersion);
        setPublished(c.published);
        setSkillIds(c.skillIds ?? []);
        if (c.download) setDownload({ price: c.download.price, unlockedVersion: c.download.unlocked ? c.artifactVersion : 0 });
        if (c.github) setGithub({ price: c.github.price, unlockedVersion: c.github.unlocked ? c.artifactVersion : 0, lastRepo: c.github.lastRepo });
        setHosting(c.hosting ?? null);
      })
      .catch((e) => {
        if (live && e instanceof ApiError && e.status !== 401) onMissing?.();
      });
    return () => {
      live = false;
      abortRef.current?.abort();
    };
  }, [convId]); // eslint-disable-line react-hooks/exhaustive-deps

  // voltou para esta conversa: cursor no campo de texto (só com mouse, para não abrir o teclado do celular)
  useEffect(() => {
    if (active && matchMedia("(pointer: fine)").matches) taRef.current?.focus({ preventScroll: true });
  }, [active]);

  // modelos prontos aparecem só num app ainda vazio
  const emptyBuild = conv?.kind === "build" && version === 0 && messages.length === 0;
  useEffect(() => {
    if (emptyBuild && templates.length === 0) api.appTemplates().then(setTemplates).catch(() => {});
  }, [emptyBuild, templates.length]);

  const applyTemplate = async (t: AppTemplate) => {
    if (applying || busy) return;
    setApplying(t.key);
    setNotice(null);
    try {
      const r = await api.useAppTemplate(convId, t.key);
      setHtml(r.artifactHtml);
      setVersion(r.artifactVersion);
      setUnseenVersion(true);
      setMessages([r.message]);
      setConv((c) => (c ? { ...c, title: r.title } : c));
      onTitle(r.title);
      onActivity();
    } catch (e) {
      setNotice({ kind: "error", text: e instanceof ApiError && e.code === "APP_JA_TEM_VERSAO" ? "Este app já tem uma versão. Crie um app novo para usar um modelo." : "Não foi possível usar o modelo agora. Tente de novo." });
    } finally {
      setApplying(null);
    }
  };

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  const readyIds = files.filter((f) => !f.uploading).map((f) => f.id);
  const readyKey = readyIds.join(",");

  // estimativa de custo enquanto digita (custo visível antes de enviar)
  useEffect(() => {
    if (!conv) return;
    const t = setTimeout(() => {
      api
        .estimate(convId, input, model, readyKey ? readyKey.split(",") : [], isBuildConv ? "off" : webMode, imageChoice)
        .then((e) => setEstimate({ label: e.model.label, expected: e.expected, reason: e.reason, webSearch: e.webSearch, image: !!e.image }))
        .catch(() => setEstimate(null));
    }, 350);
    return () => clearTimeout(t);
  }, [input, model, conv, convId, readyKey, webMode, isBuildConv, imageChoice.image, imageChoice.imageModel, imageChoice.aspectRatio]);

  const addFiles = async (list: FileList | File[]) => {
    const all = Array.from(list);
    const arr = all.slice(0, Math.max(0, MAX_FILES - files.length));
    // antes os arquivos além do limite sumiam sem aviso
    if (arr.length < all.length) setNotice({ kind: "warn", text: `Cada mensagem aceita até ${MAX_FILES} anexos; ${all.length - arr.length} ficaram de fora.` });
    for (const file of arr) {
      const tempId = `up-${Math.random().toString(36).slice(2)}`;
      const isImg = file.type.startsWith("image/");
      setFiles((fs) => [...fs, { id: tempId, name: file.name, kind: isImg ? "image" : "text", uploading: true, preview: isImg ? URL.createObjectURL(file) : undefined }]);
      try {
        const up = await api.upload(file);
        setFiles((fs) => fs.map((f) => (f.id === tempId ? up : f)));
        if (up.pages && up.truncated)
          setNotice({ kind: "warn", text: `"${file.name}" é um PDF escaneado: vou ler as ${up.pages} primeiras páginas como imagem. Para o resto, envie outro PDF com as demais páginas.` });
      } catch (e) {
        setFiles((fs) => fs.filter((f) => f.id !== tempId));
        const code = e instanceof ApiError ? e.code.split(" ")[0] : "";
        setNotice({ kind: "error", text: `Não foi possível anexar "${file.name}": ${UPLOAD_ERRORS[code] ?? (e instanceof ApiError ? e.code.replace(/_/g, " ").toLowerCase() : "erro de conexão")}.` });
      }
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  };

  // colar qualquer arquivo anexa (antes só imagem: um PDF copiado do Finder/Explorer colava só o nome dele como texto)
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(e.clipboardData.files);
    if (pasted.length) {
      e.preventDefault();
      addFiles(pasted);
    }
  };

  const chooseModel = (m: string) => {
    setModel(m);
    localStorageSet("dohko:model", m);
  };

  const send = async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || busy || sendingRef.current || !conv || files.some((f) => f.uploading)) return;
    sendingRef.current = true;
    const sentFiles = files.filter((f): f is UploadedFile => !f.uploading);
    setFiles([]);
    setInput("");
    setNotice(null);
    setBusy(true);
    const isFirst = messages.length === 0;
    const tempUser: LiveMessage = { id: `tmp-u-${Date.now()}`, role: "user", content, attachments: sentFiles.map(({ id, name, kind }) => ({ id, name, kind })) };
    const tempAsst: LiveMessage = { id: `tmp-a-${Date.now()}`, role: "assistant", content: "", streaming: true };
    setMessages((m) => [...m, tempUser, tempAsst]);
    const patch = (fn: (m: LiveMessage) => LiveMessage) => setMessages((ms) => ms.map((m) => (m.id === tempAsst.id ? fn(m) : m)));

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await sendMessage(
        convId,
        content,
        model,
        {
          onMeta: (d) => patch((m) => ({ ...m, modelLabel: d.model.label, reason: d.reason, privacy: d.privacy, webSearch: d.webSearch, image: !!d.image })),
          onDelta: (t) => patch((m) => ({ ...m, content: m.content + t })),
          onDone: (d) => {
            patch((m) => ({ ...m, id: d.messageId, content: d.content, credits: d.credits, sources: d.sources, attachments: d.attachments, streaming: false, ...(d.modelLabel ? { modelLabel: d.modelLabel } : {}) }));
            onBalance(d.balance);
            if (d.artifactHtml) {
              setHtml(d.artifactHtml);
              setVersion(d.artifactVersion ?? 0);
              setUnseenVersion(true);
            }
            if (isFirst) onTitle(content.replace(/\s+/g, " ").slice(0, 60));
            onActivity();
          },
          onError: (d) => {
            // a pergunta já está salva no servidor; com o aviso salvo também, ele fica no lugar da resposta
            if (d.messageId) patch((m) => ({ ...m, id: d.messageId!, content: m.content || (d.message ?? ""), failed: !m.content, credits: m.content ? m.credits : null, streaming: false }));
            else patch((m) => ({ ...m, streaming: false }));
            if (!d.messageId) setNotice({ kind: "error", text: d.message ?? "Algo deu errado. Nenhum crédito foi cobrado." });
            if (isFirst) onTitle(content.replace(/\s+/g, " ").slice(0, 60));
            onActivity();
          },
        },
        ac.signal,
        sentFiles.map((f) => f.id),
        isBuildConv ? "off" : webMode,
        imageChoice,
      );
    } catch (e) {
      setMessages((ms) => ms.filter((m) => m.id !== tempAsst.id || m.content));
      if (e instanceof ApiError && e.code === "LIMITE_DO_MEMBRO") {
        setMessages((ms) => ms.filter((m) => m.id !== tempUser.id));
        setInput(content);
        setFiles(sentFiles);
        setNotice({ kind: "error", text: `Você chegou ao seu limite do mês (${fmt(e.data.limit)} créditos, usados ${fmt(e.data.used)}). Fale com o dono do workspace.` });
      } else if (e instanceof ApiError && e.status === 402) {
        setMessages((ms) => ms.filter((m) => m.id !== tempUser.id));
        setInput(content);
        setFiles(sentFiles);
        setNotice({
          kind: "credits",
          text: `Créditos insuficientes: este pedido deve custar cerca de ${fmt(e.data.needed)} e você tem ${fmt(e.data.available)}.`,
        });
      } else if (e instanceof ApiError && e.code === "MODELO_DESCONHECIDO") {
        chooseModel("auto");
        setMessages((ms) => ms.filter((m) => m.id !== tempUser.id));
        setInput(content);
        setFiles(sentFiles);
        setNotice({ kind: "error", text: "O modelo escolhido não está disponível. Voltei para o Dohko One; envie de novo." });
      } else if (!(e instanceof DOMException && e.name === "AbortError")) {
        setNotice({ kind: "error", text: "Não foi possível falar com o servidor." });
      }
    } finally {
      patch((m) => ({ ...m, streaming: false }));
      setBusy(false);
      sendingRef.current = false;
      abortRef.current = null;
      taRef.current?.focus();
    }
  };

  /** A prévia mostrou erro de JavaScript: a Dohko conserta sozinha, sem cobrar créditos (1 tentativa por versão). */
  const autoFix = async (v: number, errors: PreviewError[]) => {
    if (busy || !conv || v !== version || v === 0 || fixedRef.current.has(v)) return;
    fixedRef.current.add(v);
    setBusy(true);
    setFixing(true);
    setNotice(null);
    const tempUser: LiveMessage = { id: `tmp-fu-${Date.now()}`, role: "user", content: `Correção automática (grátis): a prévia mostrou um erro e pedi para consertar.\n\nErro: ${errors[0].message}` };
    const tempAsst: LiveMessage = { id: `tmp-fa-${Date.now()}`, role: "assistant", content: "", streaming: true };
    setMessages((m) => [...m, tempUser, tempAsst]);
    const patch = (fn: (m: LiveMessage) => LiveMessage) => setMessages((ms) => ms.map((m) => (m.id === tempAsst.id ? fn(m) : m)));
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await sendAutofix(
        convId,
        v,
        errors,
        {
          onMeta: (d) => patch((m) => ({ ...m, modelLabel: d.model.label, reason: d.reason, privacy: d.privacy })),
          onDelta: (t) => patch((m) => ({ ...m, content: m.content + t })),
          onDone: (d) => {
            patch((m) => ({ ...m, id: d.messageId, content: d.content, credits: d.credits, streaming: false }));
            onBalance(d.balance);
            if (d.artifactHtml) {
              // versão que veio de correção automática não pede outra (evita laço de consertos)
              if (d.artifactVersion) fixedRef.current.add(d.artifactVersion);
              setHtml(d.artifactHtml);
              setVersion(d.artifactVersion ?? 0);
              setUnseenVersion(true);
            }
            onActivity();
          },
          onError: (d) => {
            if (d.messageId) patch((m) => ({ ...m, id: d.messageId!, content: m.content || (d.message ?? ""), failed: !m.content, credits: m.content ? m.credits : null, streaming: false }));
            else {
              patch((m) => ({ ...m, streaming: false }));
              setNotice({ kind: "error", text: d.message ?? "Não consegui consertar o app agora. Nenhum crédito foi cobrado." });
            }
            onActivity();
          },
        },
        ac.signal,
      );
    } catch (e) {
      // sem correção: tira as mensagens provisórias e, quando fizer sentido, explica
      setMessages((ms) => ms.filter((m) => m.id !== tempUser.id && m.id !== tempAsst.id));
      if (e instanceof ApiError && e.code === "LIMITE_DE_CORRECOES") {
        setNotice({ kind: "error", text: "O app da prévia mostrou um erro, mas o limite diário de correções grátis acabou. Descreva o problema no chat para eu consertar." });
      }
    } finally {
      patch((m) => ({ ...m, streaming: false }));
      setBusy(false);
      setFixing(false);
      abortRef.current = null;
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  if (!conv)
    return (
      <div className="d-skeleton d-loading" aria-label="Carregando conversa">
        <i /><i /><i />
      </div>
    );
  const isBuild = conv.kind === "build";
  const suggestions = isBuild ? BUILD_SUGGESTIONS : CHAT_SUGGESTIONS;

  const chat = (
    <section
      className={`chat ${dragging ? "dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={onDrop}
    >
      {dragging && <div className="drop-hint">Solte os arquivos para anexar</div>}
      <header className="chat-head">
        <h2 className="chat-title">{isBuild && <Icon name="zap" />}{messages.length ? conv.title : isBuild ? "Novo app" : "Nova conversa"}</h2>
        {conv.expert && <span className="expert-badge" title={conv.expert.description}><Icon name={iconForEmoji(conv.expert.emoji)} /> {conv.expert.name}</span>}
        <ModelPicker models={models} value={model} onChange={chooseModel} />
      </header>

      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <div className="logo-mark big"><img src="/dohko-icone.png" alt="Dohko" /></div>
            {conv.expert && <div className="expert-hero"><Icon name={iconForEmoji(conv.expert.emoji)} size="xl" /></div>}
            <h3>{isBuild ? "Descreva o app que você quer criar" : conv.expert ? `${conv.expert.name}: como posso ajudar?` : "Como posso ajudar?"}</h3>
            {conv.expert?.description && <p className="muted">{conv.expert.description}</p>}
            {isBuild && templates.length > 0 && (
              <div className="templates">
                <div className="templates-head">
                  <strong>Comece por um modelo pronto</strong>
                  <span className="muted small">Já funciona com dados salvos, Pix e WhatsApp. Não gasta créditos.</span>
                </div>
                <div className="template-grid">
                  {templates.map((t) => (
                    <button key={t.key} className="template-card" onClick={() => applyTemplate(t)} disabled={!!applying || busy}>
                      <span className="template-emoji"><Icon name={iconForEmoji(t.emoji, "zap")} size="md" /></span>
                      <strong>{applying === t.key ? "Criando…" : t.name}</strong>
                      <span className="muted small">{t.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {isBuild && templates.length > 0 && <div className="muted small templates-or">ou descreva do seu jeito:</div>}
            <div className="suggestions">
              {!conv.expert && suggestions.map((s) => (
                <button key={s} className="suggestion" onClick={() => send(s)}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}${m.failed ? " failed" : ""}`}>
            {m.role === "assistant" ? (
              <>
                {m.content ? (
                  <Markdown text={m.content} />
                ) : m.streaming && m.image ? (
                  <div className="gen-image-loading muted small"><Icon name="image" /> Criando a imagem… costuma levar de 10 a 40 segundos.</div>
                ) : m.streaming && m.webSearch ? (
                  <div className="muted small working"><Icon name="globe" /> Pesquisando na web…</div>
                ) : (
                  <TypingDots />
                )}
                {m.attachments && m.attachments.some((a) => a.kind === "image") && <GeneratedImages images={m.attachments.filter((a) => a.kind === "image")} />}
                {m.sources && m.sources.length > 0 && <MessageSources sources={m.sources} />}
                {!m.failed && (m.modelLabel || m.model || m.credits != null) && (
                  <div className="msg-meta">
                    <span>
                      {m.modelLabel ?? modelLabel(models, m.model)}
                      {m.reason && model === "auto" ? ` · Dohko One: ${m.reason}` : ""}
                      {m.credits != null ? ` · ${fmt(m.credits)} crédito${m.credits === 1 ? "" : "s"}` : ""}
                    </span>
                    {m.privacy && <span className="meta-item"><Icon name="lock" size="sm" /> privacidade reforçada</span>}
                    {(m.webSearch || !!m.sources?.length) && <span className="meta-item"><Icon name="globe" size="sm" /> pesquisou na web</span>}
                    {(m.image || m.attachments?.some((x) => x.kind === "image")) && <span className="meta-item"><Icon name="image" size="sm" /> imagem</span>}
                  </div>
                )}
              </>
            ) : (
              <>
                {m.attachments && m.attachments.length > 0 && (
                  <div className="msg-files">
                    {m.attachments.map((a) =>
                      a.kind === "image" ? (
                        <img key={a.id} className="msg-img" src={`/api/attachments/${a.id}`} alt={a.name} title={a.name} />
                      ) : (
                        <span key={a.id} className="file-chip"><Icon name="file-text" size="sm" /> {a.name}</span>
                      ),
                    )}
                  </div>
                )}
                <div className="bubble">{m.content}</div>
              </>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {notice && (
        <div className={`notice ${notice.kind}`}>
          <span>{notice.text}</span>
          {notice.kind === "credits" && <button className="btn gold sm" onClick={onNeedCredits}>Ver planos</button>}
          <button className="link" onClick={() => setNotice(null)} aria-label="Fechar aviso" title="Fechar aviso"><Icon name="x" /></button>
        </div>
      )}

      <div className="composer">
        {files.length > 0 && (
          <div className="pending-files">
            {files.map((f) => (
              <span key={f.id} className={`file-chip ${f.uploading ? "loading" : ""}`} title={!f.uploading && f.truncated ? "Arquivo grande: só o começo será lido" : f.name}>
                <Icon name={f.kind === "image" ? "image" : "file-text"} size="sm" /> {f.name}
                {f.uploading ? " · enviando…" : !f.uploading && f.truncated ? " · cortado" : ""}
                {!f.uploading && (
                  <button className="chip-x" onClick={() => setFiles((fs) => fs.filter((x) => x.id !== f.id))} aria-label="Remover" title="Remover"><Icon name="x" size="sm" /></button>
                )}
              </span>
            ))}
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <textarea
          onPaste={onPaste}
          ref={taRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          rows={Math.min(8, Math.max(2, input.split("\n").length))}
          placeholder={isBuild ? (version ? "Peça uma mudança no app…" : "Ex.: um app para controlar as vendas da minha loja…") : imagePrefs.image === "on" ? "Descreva a imagem que você quer…" : "Pergunte qualquer coisa ou peça uma imagem…"}
          autoFocus
        />
        <div className="composer-bar">
          <button className="attach-btn" onClick={() => fileRef.current?.click()} title="Anexar PDF, Word, planilha CSV, texto ou imagem" disabled={files.length >= MAX_FILES} aria-label="Anexar arquivo">
            <Icon name="paperclip" size="md" />
          </button>
          <SkillsMenu convId={convId} kind={isBuildConv ? "build" : "chat"} skillIds={skillIds} onChange={setSkillIds} />
          {!isBuildConv && <WebSearchToggle mode={webMode} onChange={setWebMode} willSearch={!!estimate?.webSearch} />}
          {!isBuildConv && models.images && (
            <ImageToggle mode={imagePrefs.image} onChange={(image) => setImagePrefs({ image })} willGenerate={!!estimate?.image} />
          )}
          {!isBuildConv && models.images && (estimate?.image || imagePrefs.image === "on") && (
            <ImageOptions info={models.images} prefs={imageChoice} onChange={setImagePrefs} />
          )}
          <span className="estimate small muted" title="Custo estimado antes de enviar. Você paga o custo real, que costuma ser menor.">
            {estimate ? (
              <>
                {estimate.image ? <Icon name="image" size="sm" /> : model === "auto" && <strong className="gold-text">Dohko One <Icon name="arrow-right" size="sm" /> </strong>}
                {estimate.label} · <strong>~{fmt(estimate.expected)}</strong> crédito{estimate.expected === 1 ? "" : "s"}
              </>
            ) : (
              " "
            )}
          </span>
          {busy ? (
            <button className="btn ghost sm" onClick={() => abortRef.current?.abort()}><Icon name="stop" size="sm" /> Parar</button>
          ) : (
            <button className="btn primary sm" disabled={!input.trim() || files.some((f) => f.uploading)} onClick={() => send()}><Icon name="send" size="sm" /> Enviar</button>
          )}
        </div>
      </div>
    </section>
  );

  if (!isBuild) return chat;
  const showPane = (p: "chat" | "preview") => {
    setPane(p);
    if (p === "preview") setUnseenVersion(false);
  };
  return (
    <div className="build-split" data-pane={pane}>
      <Segmented
        className="pane-tabs"
        label="Ver chat ou prévia"
        value={pane}
        onChange={showPane}
        items={[
          { id: "chat", label: <><Icon name="message" size="sm" /> Chat</> },
          { id: "preview", label: <><Icon name="zap" size="sm" /> Prévia</>, badge: unseenVersion && pane !== "preview" },
        ]}
      />
      {chat}
      <Preview active={active} convId={convId} dataApi={conv.dataApi} html={html} version={version} title={conv.title} building={busy} published={published} onPublished={setPublished} onPreviewErrors={autoFix} fixing={fixing}
        download={download}
        github={github}
        onDownloaded={(v, balance) => {
          setDownload((d) => ({ ...d, unlockedVersion: v }));
          onBalance(balance);
        }}
        onGithubSent={(v, balance) => {
          setGithub((g) => ({ ...g, unlockedVersion: v }));
          onBalance(balance);
        }}
        hosting={hosting}
        onHosting={setHosting}
        onNeedCredits={onNeedCredits}
      />
    </div>
  );
}

function TypingDots() {
  return <span className="typing"><i /><i /><i /></span>;
}

function localStorageGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* sem storage disponível */
  }
}

/** Nome do modelo para o selo da resposta: sempre um nome Dohko, nunca o ID interno. */
function modelLabel(models: ModelsData, id?: string | null) {
  if (!id) return "Dohko IA Online";
  return models.models.find((x) => x.id === id)?.label ?? models.images?.models.find((x) => x.id === id)?.label ?? "Dohko IA Online";
}
