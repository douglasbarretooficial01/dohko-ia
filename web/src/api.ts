export interface Balance {
  total: number;
  daily: { build: number; chat: number };
  general: number;
  nextExpiry: string | null;
}
export interface Plan {
  id: string;
  name: string;
  priceBRL: number;
  monthlyCredits: number;
  interval: "month" | "year";
  tierCredits: number;
  topupPriceBRL: number | null;
  tier: "free" | "basic" | "pro" | "business" | "enterprise";
  legacy?: boolean;
}
export interface WorkspaceRef {
  id: string;
  name: string;
  planId: string;
  role: "owner" | "member";
}
export type CollaboratorRole = "admin" | "collaborator";
export interface Collaborator {
  id: string;
  name: string;
  email: string;
  role: CollaboratorRole;
  disabled_at: string | null;
  /** Ainda não criou a própria senha (está com a provisória). */
  pending: boolean;
  temp_expires_at: string | null;
  created_at: string;
}
export interface CollaboratorCreated {
  id: string;
  name: string;
  email: string;
  role: CollaboratorRole;
  status: "criado" | "adicionado";
  password?: string;
  expiresAt?: string;
}
export interface Me {
  user: { id: string; name: string; email: string };
  mustChangePassword?: boolean;
  isAdmin?: boolean;
  /** Superadmin (ADMIN_EMAILS no servidor): cadastra e gerencia os colaboradores no painel. */
  isSuperAdmin?: boolean;
  role: "owner" | "member";
  workspaces: WorkspaceRef[];
  workspace: { id: string; name: string; planId: string; plan?: Plan; hasSubscription?: boolean; isBusiness?: boolean };
  balance: Balance;
}
export interface ModelInfo {
  id: string;
  label: string;
  vendor: string;
  description: string;
  tier: "fast" | "balanced" | "deep";
}
/** Modelo de geração de imagem no chat. */
export interface ImageModelInfo {
  id: string;
  label: string;
  vendor: string;
  description: string;
  estUSD: number;
  edits: boolean;
}
export type ImageMode = "auto" | "on" | "off";
export type AspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";
export interface ImagesInfo {
  /** false = o provedor de IA configurado no servidor não gera imagens. */
  available: boolean;
  simulated: boolean;
  defaultModel: string;
  models: ImageModelInfo[];
  aspectRatios: AspectRatio[];
}
/** Escolhas de imagem enviadas junto com a mensagem. */
export interface ImageChoice {
  image: ImageMode;
  imageModel: string;
  aspectRatio: AspectRatio;
}
export interface ConvSummary {
  id: string;
  kind: "chat" | "build";
  title: string;
  artifact_version: number;
  updated_at?: string;
  expert_id?: string | null;
  expert_emoji?: string | null;
  expert_name?: string | null;
  /** false = conversa criada sem nenhuma pergunta ainda (a lateral esconde, menos a aberta). */
  has_messages?: boolean;
}
export interface AppTemplate {
  key: string;
  name: string;
  emoji: string;
  description: string;
  howItWorks: string;
  suggestions: string[];
}
export interface ExpertSummary {
  id: string;
  name: string;
  emoji: string;
  description: string;
  model: string;
  created_by: string;
  created_by_name: string;
  files: number;
}
export interface ExpertDetail {
  id: string;
  name: string;
  emoji: string;
  description: string;
  instructions: string;
  model: string;
  canEdit: boolean;
  files: { id: string; name: string; size_bytes: number; truncated: boolean; chars: number }[];
  knowledgeChars: number;
  knowledgeLimit: number;
}
export interface ExpertInput {
  name: string;
  emoji: string;
  description: string;
  instructions: string;
  model: string;
}
export interface ExpertTemplate extends Omit<ExpertInput, "model"> {
  key: string;
}
export interface TeamData {
  role: "owner" | "member";
  business: boolean;
  members: {
    id: string;
    name: string;
    email: string;
    role: "owner" | "member";
    joined_at: string;
    credit_limit: number | null;
    used_this_month?: number;
    pending?: boolean;
    temp_expires_at?: string | null;
  }[];
  invites: { token: string; role: string; expires_at: string }[];
}
export interface PersonResult {
  name: string;
  email: string;
  status: "criado" | "adicionado" | "ja_e_membro" | "use_login_corporativo" | "repetido";
  password?: string;
  expiresAt?: string;
}
export interface AttachmentRef {
  id: string;
  name: string;
  kind: "text" | "image";
}
export interface UploadedFile extends AttachmentRef {
  size: number;
  chars: number;
  truncated: boolean;
  /** PDF escaneado: páginas lidas como imagem */
  pages?: number;
}
export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  model?: string | null;
  credits?: number | null;
  attachments?: AttachmentRef[];
  /** Fontes da busca na web usadas na resposta. */
  sources?: WebSource[] | null;
  /** A resposta não chegou: no lugar dela fica um aviso (a pergunta continua salva no histórico). */
  failed?: boolean;
}
export interface WebSource {
  url: string;
  title: string;
}
/** Busca na web no chat: a Dohko decide pela pergunta, sempre ou nunca. */
export type WebSearchMode = "auto" | "on" | "off";
export interface Published {
  slug: string;
  version: number;
  at: string;
}
export interface AppRecord {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
}
export interface AppData {
  env: "test" | "live";
  collections: { name: string; count: number; last_at: string }[];
  collection: string | null;
  records: AppRecord[];
}
export interface Conversation {
  id: string;
  kind: "chat" | "build";
  title: string;
  artifactHtml: string | null;
  artifactVersion: number;
  /** a versão atual já teve a correção automática grátis */
  autofixUsed?: boolean;
  dataApi: string | null;
  published: Published | null;
  expert: { id: string; name: string; emoji: string; description: string } | null;
  /** habilidades ligadas nesta conversa (ausente em servidores antigos) */
  skillIds?: string[];
  /** download pago do código (só apps): preço por versão e se a versão atual já foi liberada */
  download?: DownloadInfo | null;
  /** envio do código ao GitHub (só apps): preço por versão, versão atual já paga e último repositório usado */
  github?: (DownloadInfo & { lastRepo: string | null }) | null;
  /** hospedagem paga do app (R$ por mês) */
  hosting?: HostingInfo | null;
  messages: Message[];
}
export interface HostingInfo {
  priceBRL: number;
  active: boolean;
  until: string | null;
  renews: boolean;
  /** publicado antes da cobrança: período de cortesia, sem assinatura */
  trial?: boolean;
}
export interface DownloadInfo {
  price: number;
  unlocked: boolean;
}
export type SkillScope = "chat" | "build" | "both";
export interface Skill {
  id: string;
  name: string;
  emoji: string;
  description: string;
  instructions: string;
  appliesTo: SkillScope;
  builtin: boolean;
  createdByName?: string;
  canEdit?: boolean;
}
export interface SkillInput {
  name: string;
  emoji: string;
  description: string;
  instructions: string;
  appliesTo: SkillScope;
}
export interface SkillsData {
  builtin: Skill[];
  custom: Skill[];
  maxActive: number;
}
export interface HostedApp {
  id: string;
  title: string;
  slug: string;
  url: string;
  publishedVersion: number;
  currentVersion: number;
  publishedAt: string;
  records: number;
  hostingActive: boolean;
  hostingUntil: string | null;
  hostingRenews: boolean;
  hostingTrial?: boolean;
}

export interface AuditEntry {
  id: number;
  action: string;
  target: string | null;
  meta: Record<string, unknown> | null;
  created_at: string;
  actor_name: string | null;
  actor_email: string | null;
}
export interface SsoSettings {
  providers: { id: "google" | "microsoft"; label: string }[];
  verifiedDomain: string | null;
  verifiedProvider: string | null;
  config: { domain: string; provider: string; autoJoin: boolean; required: boolean } | null;
}

export interface AdminStats {
  days: number;
  creditValueBRL: number;
  totals: {
    actions: number;
    credits: number;
    creditsPaid: number;
    creditsFree: number;
    revenueNominalBRL: number;
    costBRL: number;
    grossMargin: number | null;
    writeoffCredits: number;
    activeWorkspaces: number;
  };
  users: { total: number; new: number };
  plans: { planId: string; name: string; workspaces: number }[];
  mrrBRL: number;
  byModel: { mode: string; model: string; actions: number; input_tokens: number; output_tokens: number; credits: number; cost: number; margin: number | null }[];
  byDay: { day: string; actions: number; credits: number; cost: number }[];
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, public data: any) {
    super(code);
  }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, data.error ?? "ERRO", data);
  return data as T;
}

export const api = {
  me: () => req<Me>("GET", "/api/me"),
  signup: (b: { name: string; email: string; password: string; company?: string; inviteToken?: string }) => req<Me>("POST", "/api/auth/signup", b),
  login: (b: { email: string; password: string; inviteToken?: string }) => req<Me>("POST", "/api/auth/login", b),
  forgot: (email: string) => req<{ ok: true }>("POST", "/api/auth/forgot", { email }),
  resetInfo: (token: string) => req<{ email: string }>("GET", `/api/auth/reset/${token}`),
  resetPassword: (token: string, password: string) => req<Me>("POST", "/api/auth/reset", { token, password }),
  changePassword: (currentPassword: string, newPassword: string) => req<Me>("POST", "/api/account/password", { currentPassword, newPassword }),
  invite: (token: string) => req<{ workspaceName: string; inviter: string }>("GET", `/api/invites/${token}`),
  acceptInvite: (token: string) => req<{ workspaceId: string }>("POST", "/api/team/accept", { token }),
  switchWorkspace: (workspaceId: string) => req("POST", "/api/workspaces/switch", { workspaceId }),
  team: () => req<TeamData>("GET", "/api/team"),
  setMemberLimit: (userId: string, limit: number | null) => req("PATCH", `/api/team/members/${userId}/limit`, { limit }),
  audit: () => req<AuditEntry[]>("GET", "/api/audit"),
  ssoProviders: () => req<{ id: "google" | "microsoft"; label: string }[]>("GET", "/api/auth/sso/providers"),
  ssoSettings: () => req<SsoSettings>("GET", "/api/sso/settings"),
  saveSso: (b: { autoJoin: boolean; required: boolean }) => req("PUT", "/api/sso/settings", b),
  removeSso: () => req("DELETE", "/api/sso/settings"),
  addPeople: (people: { name: string; email: string }[], role: "member" | "owner" = "member") =>
    req<{ results: PersonResult[]; expiresInDays: number }>("POST", "/api/team/people", { people, role }),
  newTempPassword: (userId: string) => req<{ email: string; password: string; expiresAt: string }>("POST", `/api/team/members/${userId}/temp-password`),
  createInvite: () => req<{ token: string; path: string; expiresInDays: number }>("POST", "/api/team/invites", {}),
  revokeInvite: (token: string) => req("DELETE", `/api/team/invites/${token}`),
  removeMember: (userId: string) => req("DELETE", `/api/team/members/${userId}`),
  experts: () => req<ExpertSummary[]>("GET", "/api/experts"),
  expert: (id: string) => req<ExpertDetail>("GET", `/api/experts/${id}`),
  expertTemplates: () => req<ExpertTemplate[]>("GET", "/api/expert-templates"),
  createExpert: (b: ExpertInput) => req<{ id: string }>("POST", "/api/experts", b),
  updateExpert: (id: string, b: ExpertInput) => req("PATCH", `/api/experts/${id}`, b),
  deleteExpert: (id: string) => req("DELETE", `/api/experts/${id}`),
  deleteExpertFile: (id: string, fileId: string) => req("DELETE", `/api/experts/${id}/files/${fileId}`),
  uploadExpertFile: async (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch(`/api/experts/${id}/files`, { method: "POST", body: fd, credentials: "same-origin" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, data.error ?? "ERRO", data);
    return data as { id: string; name: string; chars: number; truncated: boolean };
  },
  logout: () => req("POST", "/api/auth/logout"),
  models: () => req<{ auto: { id: string; label: string; description: string }; models: ModelInfo[]; images?: ImagesInfo }>("GET", "/api/models"),
  plans: () => req<Plan[]>("GET", "/api/plans"),
  /** Com q: busca no título e nas perguntas feitas. */
  conversations: (q?: string) => req<ConvSummary[]>("GET", `/api/conversations${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  createConversation: (kind: "chat" | "build", expertId?: string) => req<ConvSummary>("POST", "/api/conversations", { kind, expertId }),
  conversation: (id: string) => req<Conversation>("GET", `/api/conversations/${id}`),
  appTemplates: () => req<AppTemplate[]>("GET", "/api/app-templates"),
  useAppTemplate: (id: string, template: string) =>
    req<{ title: string; artifactHtml: string; artifactVersion: number; message: Message }>("POST", `/api/conversations/${id}/template`, { template }),
  rename: (id: string, title: string) => req("PATCH", `/api/conversations/${id}`, { title }),
  remove: (id: string) => req("DELETE", `/api/conversations/${id}`),
  estimate: (conversationId: string, content: string, model: string, attachmentIds: string[] = [], webSearch: WebSearchMode = "auto", image?: ImageChoice) =>
    req<{
      model: { id: string; label: string };
      reason: string;
      expected: number;
      webSearch: boolean;
      image: { aspectRatio: AspectRatio; edit: boolean; available: boolean } | null;
    }>("POST", "/api/estimate", {
      conversationId,
      content,
      model,
      attachmentIds,
      webSearch,
      ...image,
    }),
  appData: (id: string, env: "test" | "live", collection?: string) =>
    req<AppData>("GET", `/api/conversations/${id}/data?env=${env}${collection ? `&collection=${encodeURIComponent(collection)}` : ""}`),
  deleteRecord: (id: string, recordId: string) => req("DELETE", `/api/conversations/${id}/data/${recordId}`),
  clearTestData: (id: string) => req<{ deleted: number }>("DELETE", `/api/conversations/${id}/data`),
  appDataCsvUrl: (id: string, env: "test" | "live", collection: string) =>
    `/api/conversations/${id}/data.csv?env=${env}&collection=${encodeURIComponent(collection)}`,
  skills: () => req<SkillsData>("GET", "/api/skills"),
  createSkill: (b: SkillInput) => req<{ id: string }>("POST", "/api/skills", b),
  updateSkill: (id: string, b: SkillInput) => req("PATCH", `/api/skills/${encodeURIComponent(id)}`, b),
  deleteSkill: (id: string) => req("DELETE", `/api/skills/${encodeURIComponent(id)}`),
  setConversationSkills: (id: string, skillIds: string[]) => req<{ skillIds: string[] }>("PUT", `/api/conversations/${id}/skills`, { skillIds }),
  hostedApps: () => req<{ hostingPriceBRL: number; apps: HostedApp[] }>("GET", "/api/apps"),
  hostingCheckout: (id: string) => req<{ url: string }>("POST", `/api/conversations/${id}/hosting/checkout`),
  cancelHosting: (id: string) => req<{ ok: true; until: string | null }>("DELETE", `/api/conversations/${id}/hosting`),
  githubPush: (id: string, b: { token: string; repo: string; branch: string; path: string }) =>
    req<{ ok: true; commitUrl: string | null; version: number; charged: number; balance: Balance }>("POST", `/api/conversations/${id}/github`, b),
  download: (id: string) => req<{ html: string; filename: string; version: number; charged: number; balance: Balance }>("POST", `/api/conversations/${id}/download`),
  publish: (id: string) => req<{ slug: string; url: string; version: number }>("POST", `/api/conversations/${id}/publish`),
  unpublish: (id: string) => req("DELETE", `/api/conversations/${id}/publish`),
  adminStatus: () =>
    req<{ readyToSell: boolean; items: { key: string; label: string; ok: boolean; required: boolean; detail: string; howTo?: string }[] }>("GET", "/api/admin/status"),
  adminStats: (days: number) => req<AdminStats>("GET", `/api/admin/stats?days=${days}`),
  collaborators: () => req<{ collaborators: Collaborator[]; tempPasswordDays: number }>("GET", "/api/admin/collaborators"),
  addCollaborator: (b: { name: string; email: string; role: CollaboratorRole }) => req<CollaboratorCreated>("POST", "/api/admin/collaborators", b),
  updateCollaborator: (id: string, b: { role?: CollaboratorRole; active?: boolean }) => req<{ ok: true }>("PATCH", `/api/admin/collaborators/${id}`, b),
  collaboratorTempPassword: (id: string) =>
    req<{ email: string; password: string; expiresAt: string }>("POST", `/api/admin/collaborators/${id}/temp-password`),
  upload: async (file: File): Promise<UploadedFile> => {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/uploads", { method: "POST", body: fd, credentials: "same-origin" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, data.error ?? "ERRO", data);
    return data;
  },
  checkout: (planId: string) => req<{ url: string }>("POST", "/api/billing/checkout", { planId }),
  topup: (credits: number) => req<{ url: string }>("POST", "/api/billing/topup", { credits }),
  changePlan: (planId: string) => req<{ planId: string }>("POST", "/api/billing/change", { planId }),
  portal: () => req<{ url: string }>("POST", "/api/billing/portal"),
};

export interface StreamHandlers {
  onMeta: (d: {
    model: { id: string; label: string; vendor: string };
    reason: string;
    expected: number;
    privacy?: boolean;
    webSearch?: boolean;
    image?: { aspectRatio: AspectRatio; edit: boolean };
  }) => void;
  onDelta: (t: string) => void;
  onDone: (d: {
    messageId: string;
    content: string;
    credits: number;
    sources?: WebSource[] | null;
    /** Imagens geradas nesta resposta. */
    attachments?: AttachmentRef[];
    artifactVersion: number | null;
    artifactHtml: string | null;
    balance: Balance;
    /** Nome do modelo que respondeu, quando o pedido caiu num modelo de reserva. */
    modelLabel?: string;
  }) => void;
  /** messageId: o aviso de falha já foi salvo no histórico, no lugar da resposta. */
  onError: (d: { error: string; message?: string; messageId?: string | null }) => void;
}

/** Envia a mensagem e lê a resposta em streaming (SSE sobre fetch). */
export function sendMessage(
  convId: string,
  content: string,
  model: string,
  h: StreamHandlers,
  signal?: AbortSignal,
  attachmentIds: string[] = [],
  webSearch: WebSearchMode = "auto",
  image?: ImageChoice,
) {
  return streamPost(`/api/conversations/${convId}/messages`, { content, model, attachmentIds, webSearch, ...image }, h, signal);
}

/** Erro de JavaScript relatado pela prévia do app. */
export interface PreviewError {
  message: string;
  line?: number | null;
}

/** Correção automática grátis: a Dohko conserta o erro que a prévia mostrou, sem cobrar créditos. */
export function sendAutofix(convId: string, version: number, errors: PreviewError[], h: StreamHandlers, signal?: AbortSignal) {
  return streamPost(`/api/conversations/${convId}/autofix`, { version, errors }, h, signal);
}

async function streamPost(url: string, body: unknown, h: StreamHandlers, signal?: AbortSignal) {
  const r = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok || !r.body) {
    const data = await r.json().catch(() => ({}));
    throw new ApiError(r.status, data.error ?? "ERRO", data);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finished = false; // recebeu "done" ou "error"
  for (;;) {
    // o servidor manda um sinal a cada 15 s; sem nada por 2 min, a conexão morreu
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<"silent">((res) => {
      timer = setTimeout(() => res("silent"), STREAM_SILENCE_MS);
    });
    const next = await Promise.race([reader.read(), silent]).finally(() => clearTimeout(timer));
    if (next === "silent") {
      reader.cancel().catch(() => {});
      break;
    }
    const { done, value } = next;
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = block.match(/^event: (.+)$/m)?.[1];
      const raw = block.match(/^data: (.+)$/m)?.[1];
      if (!ev || !raw) continue;
      const data = JSON.parse(raw);
      if (ev === "meta") h.onMeta(data);
      else if (ev === "delta") h.onDelta(data.t);
      else if (ev === "done") {
        finished = true;
        h.onDone(data);
      } else if (ev === "error") {
        finished = true;
        h.onError(data);
      }
    }
  }
  // terminou sem "done" nem "error" (conexão caiu ou servidor travou): avisa em vez de ficar pensando
  if (!finished && !signal?.aborted) {
    h.onError({ error: "SEM_RESPOSTA", message: "A resposta foi interrompida antes de terminar. Tente enviar de novo." });
  }
}

/** Sem nenhum byte do servidor por este tempo, a conversa é dada como perdida (ele manda sinal a cada 15 s). */
const STREAM_SILENCE_MS = 120_000;

export const fmt = (n: number, max = 2) => n.toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: max });
export const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
