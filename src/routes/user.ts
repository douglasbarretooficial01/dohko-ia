import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { hashPassword, hashToken, issuedBefore, newToken, signSession, verifyPassword, verifySession, type Session } from "../auth.js";
import { LogMailer, resetEmail, type Mailer } from "../mail.js";
import { cancelHosting, changePlan, createHostingCheckout, createPlanCheckout, createPortal, createTopupCheckout, type BillingDeps } from "../billing/stripe.js";
import { hostingActive } from "../hosting.js";
import { pushToGithub } from "../github.js";
import { PLANS } from "../credits/config.js";
import type { CreditEngine } from "../credits/engine.js";
import { InsufficientCreditsError } from "../credits/engine.js";
import { ceil2, creditsFor, realCostBRL } from "../credits/pricing.js";
import type { ModelCatalog } from "../llm/models.js";
import { appDataOwnerRoutes, previewApi } from "./appdata.js";
import { autofixRequest, autofixUserNote, BUILDER_SYSTEM, CHAT_SYSTEM, extractHtml, stripHtmlBlock } from "../llm/prompts.js";
import { approxInputTokens, approxTokens, type ChatMsg, type ContentPart, type LLMProvider } from "../llm/provider.js";
import { CONFIG } from "../credits/config.js";
import { isBusinessPlan, SELLABLE_PLANS } from "../credits/plans.js";
import { audit } from "../audit.js";
import { attachmentBlock, extract, slugify, UploadError } from "../uploads.js";
import { expertRoutes, expertSystemPrompt, loadExpertContext } from "./experts.js";
import { loadActiveSkills, skillRoutes, skillsSystemNote } from "./skills.js";
import { acceptInvite, checkInvite, teamRoutes } from "./team.js";
import { ssoRequiredFor, ssoRoutes, type SsoProviderConfig } from "./sso.js";
import { adminLevelOf, collaboratorRoutes } from "./collaborators.js";
import type { StatusItem } from "../config-status.js";
import { routeTier } from "../llm/router.js";
import { shouldSearch, WEB_SEARCH, webSearchNote, type WebSearchMode } from "../llm/websearch.js";
import type { StreamResult } from "../llm/provider.js";
import {
  ASPECT_RATIOS,
  IMAGE_GEN,
  ImageCatalog,
  imageReply,
  looksLikeImageEdit,
  NO_IMAGE_PROVIDER_REPLY,
  shouldGenerateImage,
  type AspectRatio,
  type ImageMode,
  type ImageModelInfo,
} from "../llm/images.js";
import { appTemplateList, findAppTemplate, templateIntro } from "../app-templates/index.js";

declare module "fastify" {
  interface FastifyRequest {
    session?: Session;
    role?: "owner" | "member";
  }
}

export interface UserRoutesDeps {
  pool: pg.Pool;
  engine: CreditEngine;
  catalog: ModelCatalog;
  provider: LLMProvider;
  sessionSecret: string;
  secureCookies: boolean;
  billing: () => BillingDeps;
  adminEmails?: string[];
  mailer?: Mailer;
  appUrl?: string;
  ssoProviders?: SsoProviderConfig[];
  configStatus?: () => StatusItem[];
  /** Modelos de geração de imagem (padrão: DEFAULT_IMAGE_MODELS). */
  imageCatalog?: ImageCatalog;
  /** fetch usado para falar com o GitHub (padrão: fetch global). */
  githubFetch?: typeof fetch;
}

/** Créditos que a pessoa usou no mês corrente (horário de Brasília). */
export const MONTH_USAGE_SQL = `select coalesce(sum(credits), 0) as used from action_usage
  where workspace_id = $1 and user_id = $2
    and created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'`;

const RESET_TTL_MIN = 60;
const RESET_MAX_PER_HOUR = 3;

interface AttachmentRow {
  id: string;
  name: string;
  mime: string;
  kind: "text" | "image";
  text_content: string | null;
  data: Buffer | null;
  /** PDF escaneado: páginas em JPEG */
  pages?: Buffer[] | null;
  truncated: boolean;
  message_id?: string | null;
}

const COOKIE = "dohko_session";
const HISTORY_LIMIT = 30;
// avisos gravados no histórico no lugar da resposta quando ela não chega (a pergunta nunca se perde)
const FAILED_NOTE = "A Dohko não conseguiu responder agora. Nenhum crédito foi cobrado. Tente enviar de novo.";
const CANCELLED_NOTE = "Resposta interrompida antes de começar. Nenhum crédito foi cobrado.";
const INTERNAL_ERROR_NOTE = "Algo deu errado ao salvar esta resposta. Tente enviar de novo.";
const LIMITS = {
  chat: { maxTokens: 4_000, expectedOut: 900 },
  build: { maxTokens: 16_000, expectedOut: 7_000 },
};

type Kind = "chat" | "build";

/** Correções automáticas grátis por workspace a cada 24 h (protege a margem contra uso abusivo). */
export const AUTOFIX_DAILY_LIMIT = 30;

/** Busca na web no chat: "auto" (a Dohko decide pela pergunta), "on" ou "off". */
const WEB_SEARCH_MODE = z.enum(["auto", "on", "off"]).default("auto");
/** Geração de imagem no chat: "auto" (a Dohko percebe o pedido), "on" (a mensagem vira imagem) ou "off". */
const IMAGE_FIELDS = {
  image: z.enum(["auto", "on", "off"]).default("auto"),
  imageModel: z.string().max(80).default("auto"),
  aspectRatio: z.enum(ASPECT_RATIOS).default("1:1"),
};
interface ImageChoice {
  mode: ImageMode;
  model: string;
  aspect: AspectRatio;
}

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export async function userRoutes(app: FastifyInstance, d: UserRoutesDeps) {
  const { pool, engine, catalog } = d;
  /** Modelo do catálogo que de fato respondeu (o pedido pode ter caído num de reserva). */
  const servedModel = <M extends { id: string }>(u: { servedModel?: string }, requested: M): M | (typeof catalog.models)[number] =>
    (u.servedModel && catalog.models.find((m) => m.providerModel === u.servedModel)) || requested;
  const imageCatalog = d.imageCatalog ?? new ImageCatalog();
  const requireBusiness = async (wid: string) => {
    const r = await pool.query("select plan_id from workspaces where id = $1", [wid]);
    if (!isBusinessPlan(r.rows[0]?.plan_id)) throw err(403, "RECURSO_DO_BUSINESS");
  };
  const admins = new Set((d.adminEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean));
  const adminLevel = async (uid: string) => {
    const u = await pool.query("select email, platform_role, disabled_at from users where id = $1", [uid]);
    return u.rowCount ? adminLevelOf(admins, u.rows[0]) : null;
  };

  const setSession = (reply: FastifyReply, uid: string, wid: string) =>
    reply.setCookie(COOKIE, signSession({ uid, wid }, d.sessionSecret), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: d.secureCookies,
      maxAge: 30 * 86400,
    });

  // Tudo em /api exige sessão, exceto cadastro e login
  app.addHook("preHandler", async (req) => {
    if (["/api/auth/signup", "/api/auth/login", "/api/auth/forgot", "/api/auth/reset", "/api/auth/sso/"].some((p) => req.url.startsWith(p))) return;
    if (req.method === "GET" && req.url.startsWith("/api/invites/")) return;
    const s = verifySession(req.cookies[COOKIE], d.sessionSecret);
    if (!s) throw err(401, "SESSAO_INVALIDA");
    // quem foi removido da equipe perde o acesso na hora, mesmo com o cookie válido;
    // depois de uma troca de senha, sessões emitidas antes dela deixam de valer
    const m = await pool.query(
      "select m.role, u.password_changed_at, u.must_change_password, u.disabled_at from memberships m join users u on u.id = m.user_id where m.user_id = $1 and m.workspace_id = $2",
      [s.uid, s.wid],
    );
    if (!m.rowCount) throw err(401, "SESSAO_INVALIDA");
    // acesso desativado pelo superadmin: perde o acesso na hora
    if (m.rows[0].disabled_at) throw err(401, "ACESSO_DESATIVADO");
    const changed = m.rows[0].password_changed_at as Date | null;
    if (issuedBefore(s, changed)) throw err(401, "SESSAO_INVALIDA");
    req.session = s;
    req.role = m.rows[0].role;
    // conta com senha provisória: só pode ver quem é, trocar a senha ou sair
    if (m.rows[0].must_change_password) {
      const allowed = (req.method === "GET" && req.url === "/api/me") || ["/api/account/password", "/api/auth/logout"].includes(req.url);
      if (!allowed) throw err(403, "TROQUE_A_SENHA");
    }
  });

  const me = async (uid: string, wid: string) => {
    await engine.grantDaily(wid);
    const r = await pool.query(
      `select u.id, u.name, u.email, u.must_change_password, u.platform_role, u.disabled_at, w.id as wid, w.name as wname, w.plan_id, w.stripe_subscription_id
       from users u join memberships m on m.user_id = u.id join workspaces w on w.id = m.workspace_id
       where u.id = $1 and w.id = $2`,
      [uid, wid],
    );
    if (!r.rowCount) throw err(401, "SESSAO_INVALIDA");
    const x = r.rows[0];
    const ws = await pool.query(
      `select w.id, w.name, w.plan_id, m.role from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by m.created_at`,
      [uid],
    );
    return {
      workspaces: ws.rows.map((w) => ({ id: w.id, name: w.name, planId: w.plan_id, role: w.role })),
      role: ws.rows.find((w) => w.id === wid)?.role ?? "member",
      user: { id: x.id, name: x.name, email: x.email },
      mustChangePassword: !!x.must_change_password,
      isAdmin: !!adminLevelOf(admins, x),
      isSuperAdmin: adminLevelOf(admins, x) === "super",
      workspace: {
        id: x.wid,
        name: x.wname,
        planId: x.plan_id,
        plan: PLANS[x.plan_id],
        hasSubscription: !!x.stripe_subscription_id,
        isBusiness: isBusinessPlan(x.plan_id),
      },
      balance: await engine.balance(wid),
    };
  };

  // ---------- Conta ----------

  app.post("/api/auth/signup", async (req, reply) => {
    const b = z
      .object({
        name: z.string().trim().min(2),
        email: z.string().trim().toLowerCase().email(),
        password: z.string().min(8, "A senha precisa de pelo menos 8 caracteres"),
        company: z.string().trim().min(1).optional(),
        inviteToken: z.string().optional(),
      })
      .parse(req.body);
    const exists = await pool.query("select 1 from users where email = $1", [b.email]);
    if (exists.rowCount) throw err(409, "EMAIL_JA_CADASTRADO");
    if (await ssoRequiredFor(pool, b.email)) throw err(403, "USE_O_LOGIN_CORPORATIVO");
    if (b.inviteToken) await checkInvite(pool, b.inviteToken); // erro claro antes de criar a conta
    const uid = `usr_${randomUUID()}`;
    let wid = `ws_${randomUUID()}`;
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("insert into users (id, name, email, password_hash) values ($1,$2,$3,$4)", [uid, b.name, b.email, await hashPassword(b.password)]);
      if (b.inviteToken) {
        wid = await acceptInvite(c, b.inviteToken, uid); // entra na equipe de quem convidou
      } else {
        await c.query("insert into workspaces (id, name) values ($1,$2)", [wid, b.company ?? b.name]);
        await c.query("insert into memberships (user_id, workspace_id) values ($1,$2)", [uid, wid]);
      }
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
    setSession(reply, uid, wid);
    return reply.code(201).send(await me(uid, wid));
  });

  app.post("/api/auth/login", async (req, reply) => {
    const b = z.object({ email: z.string().trim().toLowerCase(), password: z.string(), inviteToken: z.string().optional() }).parse(req.body);
    const r = await pool.query(
      `select u.id, u.password_hash, u.must_change_password, u.temp_password_expires_at, u.disabled_at, m.workspace_id from users u join memberships m on m.user_id = u.id
       where u.email = $1 order by m.created_at limit 1`,
      [b.email],
    );
    if (!r.rowCount || !(await verifyPassword(b.password, r.rows[0].password_hash))) throw err(401, "EMAIL_OU_SENHA_INVALIDOS");
    if (r.rows[0].disabled_at) throw err(403, "ACESSO_DESATIVADO"); // só depois da senha certa (não revela contas)
    const exp = r.rows[0].temp_password_expires_at as Date | null;
    if (r.rows[0].must_change_password && exp && exp < new Date()) throw err(401, "SENHA_PROVISORIA_EXPIRADA");
    if (await ssoRequiredFor(pool, b.email)) throw err(403, "USE_O_LOGIN_CORPORATIVO");
    const wid = b.inviteToken ? await acceptInvite(pool, b.inviteToken, r.rows[0].id) : r.rows[0].workspace_id;
    setSession(reply, r.rows[0].id, wid);
    return me(r.rows[0].id, wid);
  });

  // ---------- Recuperação de senha ----------

  const mailer = d.mailer ?? new LogMailer((msg) => app.log.info(msg));

  // Sempre responde igual, exista ou não a conta (não revela quais e-mails estão cadastrados)
  app.post("/api/auth/forgot", async (req) => {
    const { email } = z.object({ email: z.string().trim().toLowerCase().email() }).parse(req.body);
    const u = await pool.query("select id, name, email from users where email = $1 and disabled_at is null", [email]);
    if (u.rowCount && !(await ssoRequiredFor(pool, email))) {
      const user = u.rows[0];
      const recent = await pool.query("select count(*)::int as n from password_resets where user_id = $1 and created_at > now() - interval '1 hour'", [user.id]);
      if (recent.rows[0].n < RESET_MAX_PER_HOUR) {
        const token = newToken();
        await pool.query("insert into password_resets (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(mins => $3))", [
          hashToken(token),
          user.id,
          RESET_TTL_MIN,
        ]);
        const link = `${(d.appUrl ?? "").replace(/\/$/, "")}/?redefinir=${token}`;
        try {
          await mailer.send({ to: user.email, ...resetEmail(user.name, link) });
        } catch (e) {
          req.log.error(e, "falha ao enviar e-mail de redefinição");
        }
      }
    }
    return { ok: true };
  });

  const findReset = async (token: string) => {
    const r = await pool.query(
      "select r.user_id, r.expires_at, r.used_at, u.email, u.disabled_at from password_resets r join users u on u.id = r.user_id where r.token_hash = $1",
      [hashToken(token)],
    );
    if (!r.rowCount) throw err(404, "LINK_INVALIDO");
    if (r.rows[0].disabled_at) throw err(403, "ACESSO_DESATIVADO");
    if (r.rows[0].used_at) throw err(410, "LINK_JA_USADO");
    if (new Date(r.rows[0].expires_at) < new Date()) throw err(410, "LINK_EXPIRADO");
    return r.rows[0] as { user_id: string; email: string };
  };

  app.get("/api/auth/reset/:token", async (req) => {
    const { token } = z.object({ token: z.string().min(10) }).parse(req.params);
    const r = await findReset(token);
    return { email: r.email };
  });

  app.post("/api/auth/reset", async (req, reply) => {
    const b = z.object({ token: z.string().min(10), password: z.string().min(8, "A senha precisa de pelo menos 8 caracteres") }).parse(req.body);
    const r = await findReset(b.token);
    const hash = await hashPassword(b.password);
    const c = await pool.connect();
    try {
      await c.query("begin");
      // marca o link como usado de forma atômica (dois cliques simultâneos não trocam a senha duas vezes)
      const used = await c.query("update password_resets set used_at = now() where token_hash = $1 and used_at is null", [hashToken(b.token)]);
      if (!used.rowCount) throw err(410, "LINK_JA_USADO");
      await c.query(
        "update users set password_hash = $2, password_changed_at = $3, must_change_password = false, temp_password_expires_at = null where id = $1",
        [r.user_id, hash, new Date()],
      );
      await c.query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [r.user_id]); // invalida outros links
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
    const m = await pool.query("select workspace_id from memberships where user_id = $1 order by created_at limit 1", [r.user_id]);
    if (!m.rowCount) throw err(409, "CONTA_SEM_WORKSPACE");
    setSession(reply, r.user_id, m.rows[0].workspace_id);
    return me(r.user_id, m.rows[0].workspace_id);
  });

  // Troca de senha com a sessão aberta: confere a senha atual, derruba as outras sessões e mantém esta.
  // Também é o primeiro acesso de quem recebeu senha provisória (libera o uso da conta).
  app.post("/api/account/password", async (req, reply) => {
    const b = z
      .object({ currentPassword: z.string().min(1), newPassword: z.string().min(8, "A senha precisa de pelo menos 8 caracteres").max(200) })
      .parse(req.body);
    const { uid, wid } = req.session!;
    const u = await pool.query("select email, password_hash from users where id = $1", [uid]);
    if (!u.rowCount) throw err(401, "SESSAO_INVALIDA");
    if (await ssoRequiredFor(pool, u.rows[0].email)) throw err(403, "USE_O_LOGIN_CORPORATIVO");
    if (!(await verifyPassword(b.currentPassword, u.rows[0].password_hash))) throw err(400, "SENHA_ATUAL_INCORRETA");
    if (b.currentPassword === b.newPassword) throw err(400, "SENHA_IGUAL_A_ATUAL");
    // relógio da API (o mesmo que assina a sessão): a sessão nova é sempre posterior à troca
    await pool.query(
      "update users set password_hash = $2, password_changed_at = $3, must_change_password = false, temp_password_expires_at = null where id = $1",
      [uid, await hashPassword(b.newPassword), new Date()],
    );
    await pool.query("update password_resets set used_at = now() where user_id = $1 and used_at is null", [uid]); // links pendentes deixam de valer
    await audit(pool, wid, uid, "account.password_changed", u.rows[0].email);
    setSession(reply, uid, wid);
    return me(uid, wid);
  });

  app.post("/api/auth/logout", async (_req, reply) => {
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/me", async (req) => me(req.session!.uid, req.session!.wid));

  app.get("/api/models", async () => ({
    auto: { id: "auto", label: "Dohko One", description: "Escolhe automaticamente o melhor modelo para cada pedido" },
    models: catalog.list(),
    images: {
      // false com a chave da Anthropic direto: o chat explica que precisa do OpenRouter
      available: !!d.provider.generateImage,
      simulated: d.provider.name === "mock",
      defaultModel: imageCatalog.default.id,
      models: imageCatalog.list(),
      aspectRatios: ASPECT_RATIOS,
    },
  }));

  app.get("/api/plans", async () => SELLABLE_PLANS());

  app.get("/api/ledger", async (req) => {
    const r = await pool.query(
      `select l.type, l.amount, l.action_id, l.created_at, b.kind
       from credit_ledger l left join credit_buckets b on b.id = l.bucket_id
       where l.workspace_id = $1 and l.type in ('grant','debit','expire','writeoff')
       order by l.created_at desc limit 100`,
      [req.session!.wid],
    );
    return r.rows;
  });

  // ---------- Conversas ----------

  const loadConv = async (req: FastifyRequest, id: string) => {
    const r = await pool.query("select * from conversations where id = $1 and workspace_id = $2 and user_id = $3", [id, req.session!.wid, req.session!.uid]);
    if (!r.rowCount) throw err(404, "CONVERSA_NAO_ENCONTRADA");
    return r.rows[0];
  };

  // Falha sem resposta: a pergunta já está salva; no lugar da resposta grava um aviso (failed = true), para o
  // histórico nunca perder a pergunta nem ficar com ela sozinha. Avisos não voltam para o modelo (buildTurn).
  // partial = já tinha chegado texto: ele é guardado como resposta normal (com o aviso no fim) e volta para o modelo.
  const saveFailedReply = async (req: FastifyRequest, convId: string, content: string, partial = false): Promise<string | null> => {
    const msgId = `msg_${randomUUID()}`;
    try {
      await pool.query("insert into messages (id, conversation_id, role, content, credits, failed) values ($1,$2,'assistant',$3,$4,$5)", [msgId, convId, content, partial ? null : 0, !partial]);
      await pool.query("update conversations set updated_at = now() where id = $1", [convId]);
      return msgId;
    } catch (e) {
      req.log.error(e, "falha ao salvar o aviso de erro no histórico");
      return null;
    }
  };

  // Lateral (como no ChatGPT): conversas mais recentes primeiro. Conversa vazia ("Novo chat" sem pergunta) some da lista
  // depois de 1 dia, para não empurrar as perguntas de verdade para baixo. Com q: busca no título e nas perguntas.
  app.get("/api/conversations", async (req) => {
    const { kind, q } = z
      .object({ kind: z.enum(["chat", "build"]).optional(), q: z.string().trim().max(100).optional() })
      .parse(req.query);
    const term = q ? `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
    const r = await pool.query(
      `select c.id, c.kind, c.title, c.artifact_version, c.updated_at, c.expert_id, e.emoji as expert_emoji, e.name as expert_name,
              exists (select 1 from messages m where m.conversation_id = c.id) as has_messages
       from conversations c left join experts e on e.id = c.expert_id
       where c.workspace_id = $1 and c.user_id = $2 and ($3::text is null or c.kind = $3)
         and (exists (select 1 from messages m where m.conversation_id = c.id) or c.artifact_version > 0 or c.updated_at > now() - interval '1 day')
         and ($4::text is null or c.title ilike $4
              or exists (select 1 from messages m where m.conversation_id = c.id and m.role = 'user' and m.content ilike $4))
       order by c.updated_at desc limit $5`,
      [req.session!.wid, req.session!.uid, kind ?? null, term, term ? 50 : 200],
    );
    return r.rows;
  });

  app.post("/api/conversations", async (req, reply) => {
    const b = z
      .object({ kind: z.enum(["chat", "build"]), title: z.string().trim().min(1).max(120).optional(), expertId: z.string().optional() })
      .parse(req.body);
    let expert: { emoji: string; name: string } | null = null;
    if (b.expertId) {
      if (b.kind !== "chat") throw err(400, "ESPECIALISTA_SO_NO_CHAT");
      const e = await pool.query("select emoji, name from experts where id = $1 and workspace_id = $2", [b.expertId, req.session!.wid]);
      if (!e.rowCount) throw err(404, "ESPECIALISTA_NAO_ENCONTRADO");
      expert = e.rows[0];
    }
    const id = `cv_${randomUUID()}`;
    const title = b.title ?? (b.kind === "build" ? "Novo app" : "Nova conversa");
    await pool.query("insert into conversations (id, workspace_id, user_id, kind, title, expert_id) values ($1,$2,$3,$4,$5,$6)", [
      id,
      req.session!.wid,
      req.session!.uid,
      b.kind,
      title,
      b.expertId ?? null,
    ]);
    return reply.code(201).send({ id, kind: b.kind, title, artifact_version: 0, expert_id: b.expertId ?? null, expert_emoji: expert?.emoji ?? null, expert_name: expert?.name ?? null });
  });

  // Modelos de negócio prontos: o app nasce na versão 1, sem chamar o modelo (não gasta créditos)
  app.get("/api/app-templates", async () => appTemplateList());

  app.post("/api/conversations/:id/template", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { template } = z.object({ template: z.string().max(40) }).parse(req.body);
    const t = findAppTemplate(template);
    if (!t) throw err(404, "MODELO_NAO_ENCONTRADO");
    const c = await loadConv(req, id);
    if (c.kind !== "build") throw err(400, "MODELO_SO_NO_CONSTRUTOR");
    // só num app vazio: nunca sobrescreve versões que o usuário já tem
    const r = await pool.query(
      `update conversations set artifact_html = $2, artifact_version = 1,
              title = case when title = 'Novo app' then $3 else title end, updated_at = now()
       where id = $1 and artifact_version = 0 returning title, artifact_version`,
      [id, t.html, t.name],
    );
    if (!r.rowCount) throw err(409, "APP_JA_TEM_VERSAO");
    const content = templateIntro(t);
    const msgId = `msg_${randomUUID()}`;
    await pool.query("insert into messages (id, conversation_id, role, content, model, credits) values ($1,$2,'assistant',$3,null,null)", [msgId, id, content]);
    await audit(pool, req.session!.wid, req.session!.uid, "app.template", r.rows[0].title, { template: t.key });
    return {
      title: r.rows[0].title,
      artifactHtml: t.html,
      artifactVersion: 1,
      message: { id: msgId, role: "assistant", content, model: null, credits: null, created_at: new Date().toISOString() },
    };
  });

  app.get("/api/conversations/:id", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const c = await loadConv(req, id);
    const m = await pool.query("select id, role, content, model, credits, sources, failed, created_at from messages where conversation_id = $1 order by created_at", [id]);
    const att = await pool.query(
      `select a.id, a.name, a.kind, a.message_id from attachments a join messages m on m.id = a.message_id where m.conversation_id = $1 order by a.created_at`,
      [id],
    );
    const byMsg = new Map<string, { id: string; name: string; kind: string }[]>();
    for (const a of att.rows) byMsg.set(a.message_id, [...(byMsg.get(a.message_id) ?? []), { id: a.id, name: a.name, kind: a.kind }]);
    return {
      id: c.id,
      kind: c.kind,
      title: c.title,
      artifactHtml: c.artifact_html,
      artifactVersion: c.artifact_version,
      // a versão atual já passou pela correção automática (ou veio dela): a prévia não pede de novo
      autofixUsed: (c.autofix_attempted_version ?? 0) >= c.artifact_version || c.autofix_made_version === c.artifact_version,
      dataApi: c.kind === "build" ? previewApi(d.sessionSecret, c.id) : null,
      published: c.published_slug ? { slug: c.published_slug, version: c.published_version, at: c.published_at } : null,
      expert: c.expert_id ? (await pool.query("select id, name, emoji, description from experts where id = $1", [c.expert_id])).rows[0] ?? null : null,
      skillIds: c.skill_ids ?? [],
      download: c.kind === "build" ? await downloadInfo(c) : null,
      github: c.kind === "build" ? await githubInfo(c) : null,
      hosting: c.kind === "build" ? hostingInfo(c) : null,
      messages: m.rows.map((r) => ({ ...r, attachments: byMsg.get(r.id) ?? [] })),
    };
  });

  app.patch("/api/conversations/:id", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z.object({ title: z.string().trim().min(1).max(120) }).parse(req.body);
    await loadConv(req, id);
    await pool.query("update conversations set title = $2 where id = $1", [id, b.title]);
    return { ok: true };
  });

  app.delete("/api/conversations/:id", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await loadConv(req, id);
    await pool.query("delete from conversations where id = $1", [id]);
    return { ok: true };
  });

  // ---------- Montagem do pedido ao modelo ----------

  const buildTurn = async (
    conv: any,
    content: string,
    modelChoice: string,
    attachments: AttachmentRow[] = [],
    webMode: WebSearchMode = "auto",
    img: ImageChoice = { mode: "auto", model: "auto", aspect: "1:1" },
  ) => {
    const kind: Kind = conv.kind;
    const hist = await pool.query(
      `select id, role, content from (select id, role, content, created_at from messages where conversation_id = $1 and not failed order by created_at desc limit $2) t order by created_at`,
      [conv.id, HISTORY_LIMIT],
    );
    // anexos de mensagens anteriores entram como texto (imagens viram uma nota)
    const histAtt = hist.rowCount
      ? (await pool.query("select id, message_id, name, kind, text_content, truncated from attachments where message_id = any($1)", [hist.rows.map((r) => r.id)])).rows
      : [];

    // ---- geração de imagem: a mensagem vira uma imagem em vez de uma resposta em texto ----
    const lastAsst = [...hist.rows].reverse().find((r) => r.role === "assistant");
    const prevImage = lastAsst ? histAtt.find((a) => a.message_id === lastAsst.id && a.kind === "image") : undefined;
    if (shouldGenerateImage(img.mode, kind, content, !!prevImage)) {
      let model: ImageModelInfo;
      if (img.model === "auto") model = imageCatalog.default;
      else {
        const m = imageCatalog.get(img.model);
        if (!m) throw err(400, "MODELO_DE_IMAGEM_DESCONHECIDO");
        model = m;
      }
      // referências: fotos anexadas agora; sem anexo, a imagem anterior quando o pedido é um ajuste ("agora deixe o fundo azul")
      const refRows: { mime: string; data: Buffer }[] = attachments.filter((a) => a.kind === "image" && a.data) as { mime: string; data: Buffer }[];
      if (!refRows.length && prevImage && looksLikeImageEdit(content)) {
        const r = await pool.query("select mime, data from attachments where id = $1", [prevImage.id]);
        if (r.rows[0]?.data) refRows.push(r.rows[0]);
      }
      const references = model.edits ? refRows.slice(0, IMAGE_GEN.maxReferences).map((a) => `data:${a.mime};base64,${a.data.toString("base64")}`) : [];
      const available = !!d.provider.generateImage;
      const expected = available ? creditsFor({ mode: "chat", calls: [], toolCostsUSD: model.estUSD }) : 0;
      return {
        kind,
        modelId: catalog.tierDefault.fast,
        reason: "geração de imagem",
        messages: [] as ChatMsg[],
        inputTokens: 0,
        expected,
        reserve: available ? ceil2(Math.max(expected * 1.5, 0.05)) : 0,
        web: false,
        image: { model, aspect: img.aspect, references, edited: references.length > 0, available },
      };
    }

    const web = shouldSearch(webMode, kind, content);
    const history: ChatMsg[] = [];
    for (const r of hist.rows) {
      const extra = histAtt
        .filter((a) => a.message_id === r.id)
        .map((a) => (a.kind === "text" ? attachmentBlock(a) : r.role === "assistant" ? `\n\n[imagem gerada: ${a.name}]` : `\n\n[imagem enviada antes: ${a.name}]`))
        .join("");
      const text = r.content + extra;
      // pergunta que ficou sem resposta (falhou) seguida de outra: junta as duas, os modelos esperam papéis alternados
      const last = history[history.length - 1];
      if (last && last.role === r.role) last.content = `${last.content as string}\n\n${text}`;
      else history.push({ role: r.role, content: text });
    }
    const attText = attachments.filter((a) => a.kind === "text").map(attachmentBlock).join("");
    const images = attachments.filter((a) => a.kind === "image");
    // PDF escaneado: avisa o modelo e manda cada página como imagem
    const scanNote = images
      .filter((a) => a.pages?.length)
      .map((a) => `\n\n[arquivo "${a.name.replace(/"/g, "'")}": PDF escaneado, ${a.pages!.length} página(s) enviadas como imagem a seguir${a.truncated ? ", só as primeiras" : ""}; leia o texto delas]`)
      .join("");
    const imageUrls = images.flatMap((a) => (a.pages?.length ? a.pages.map((p) => `data:image/jpeg;base64,${p.toString("base64")}`) : [`data:${a.mime};base64,${a.data!.toString("base64")}`]));
    const historyChars = history.reduce((s, m) => s + (m.content as string).length, 0) + attText.length;

    const expert = conv.expert_id ? await loadExpertContext(pool, conv.expert_id) : null;
    if (expert && modelChoice === "auto" && expert.model !== "auto" && catalog.get(expert.model)) modelChoice = expert.model;
    const knowledgeChars = expert?.knowledge.length ?? 0;

    let modelId: string;
    let reason: string;
    if (modelChoice === "auto") {
      if (kind === "build") {
        modelId = catalog.tierDefault.build;
        reason = "construção de app";
      } else {
        const r = images.length ? { tier: "balanced" as const, reason: "pedido com imagem" } : routeTier(content, historyChars + knowledgeChars);
        modelId = catalog.tierDefault[r.tier];
        reason = r.reason;
      }
    } else {
      if (!catalog.get(modelChoice)) throw err(400, "MODELO_DESCONHECIDO");
      modelId = modelChoice;
      reason = expert && expert.model === modelChoice ? `padrão do especialista ${expert.name}` : "escolhido por você";
    }

    const baseSystem = kind === "build" ? BUILDER_SYSTEM(conv.artifact_html) : expert ? expertSystemPrompt(CHAT_SYSTEM, expert) : CHAT_SYSTEM;
    const skills = await loadActiveSkills(pool, conv.workspace_id, conv.skill_ids ?? [], kind);
    const withSkills = baseSystem + skillsSystemNote(skills);
    const system = web ? `${withSkills}\n\n${webSearchNote()}` : withSkills;
    // a pergunta anterior ficou sem resposta (falhou): vai junto com esta, para os papéis continuarem alternados
    const unanswered = history.at(-1)?.role === "user" ? (history.pop()!.content as string) : null;
    const text = (unanswered ? `${unanswered}\n\n` : "") + content + attText + scanNote;
    const userContent: ChatMsg["content"] = imageUrls.length
      ? [{ type: "text", text } as ContentPart, ...imageUrls.map((url) => ({ type: "image_url", image_url: { url } }) as ContentPart)]
      : text;
    const messages: ChatMsg[] = [{ role: "system", content: system }, ...history, { role: "user", content: userContent }];
    // com busca na web, os resultados entram como tokens de entrada e a busca tem custo próprio
    const inputTokens = approxInputTokens(messages) + (web ? WEB_SEARCH.approxInputTokens : 0);
    const expected = creditsFor({
      mode: kind,
      calls: [{ model: modelId, inputTokens, outputTokens: LIMITS[kind].expectedOut }],
      toolCostsUSD: web ? (d.provider.webSearchUSD ?? 0) : 0,
    });
    const reserve = ceil2(Math.max(expected * 1.5, kind === "build" ? 0.5 : 0.05));
    return { kind, modelId, reason, messages, inputTokens, expected, reserve, web, image: null };
  };

  const loadPending = async (req: FastifyRequest, ids: string[]) => {
    if (!ids.length) return [] as AttachmentRow[];
    const r = await pool.query(
      `select id, name, mime, kind, text_content, data, pages, truncated from attachments
       where id = any($1) and workspace_id = $2 and user_id = $3 and message_id is null`,
      [ids, req.session!.wid, req.session!.uid],
    );
    if (r.rowCount !== ids.length) throw err(400, "ANEXO_INVALIDO");
    return r.rows as AttachmentRow[];
  };

  app.post("/api/estimate", async (req) => {
    const b = z
      .object({
        conversationId: z.string(),
        content: z.string(),
        model: z.string().default("auto"),
        attachmentIds: z.array(z.string()).max(5).default([]),
        webSearch: WEB_SEARCH_MODE,
        ...IMAGE_FIELDS,
      })
      .parse(req.body);
    const conv = await loadConv(req, b.conversationId);
    const t = await buildTurn(conv, b.content || " ", b.model, await loadPending(req, b.attachmentIds), b.webSearch, {
      mode: b.image,
      model: b.imageModel,
      aspect: b.aspectRatio,
    });
    if (t.image) {
      const im = t.image;
      return {
        model: { id: im.model.id, label: im.model.label },
        reason: t.reason,
        expected: t.expected,
        webSearch: false,
        image: { aspectRatio: im.aspect, edit: im.edited, available: im.available },
      };
    }
    const m = catalog.get(t.modelId)!;
    return { model: { id: m.id, label: m.label }, reason: t.reason, expected: t.expected, webSearch: t.web, image: null };
  });

  // ---------- Geração de imagem (dentro do mesmo SSE do chat) ----------
  // Mesmo fluxo de créditos: reserva → gera → settle pelo custo real (usage.cost do OpenRouter) | release se não veio imagem.
  // A imagem fica em attachments (kind "image") ligada à resposta da Dohko; aparece no painel de margem como "image:<modelo>".
  const runImage = async (o: {
    req: FastifyRequest;
    res: import("node:http").ServerResponse;
    send: (event: string, data: unknown) => void;
    abort: AbortController;
    wid: string;
    convId: string;
    prompt: string;
    actionId: string;
    business: boolean;
    expected: number;
    model: ImageModelInfo;
    aspect: AspectRatio;
    references: string[];
    edited: boolean;
    available: boolean;
  }) => {
    const { req, res, send, wid, actionId, model } = o;
    const uid = req.session!.uid;
    send("meta", {
      model: { id: model.id, label: model.label, vendor: model.vendor },
      reason: "geração de imagem",
      expected: o.expected,
      privacy: o.business,
      webSearch: false,
      image: { aspectRatio: o.aspect, edit: o.edited },
    });
    const saveReply = async (content: string, credits: number | null) => {
      const msgId = `msg_${randomUUID()}`;
      await pool.query("insert into messages (id, conversation_id, role, content, model, credits) values ($1,$2,'assistant',$3,$4,$5)", [msgId, o.convId, content, model.id, credits]);
      await pool.query("update conversations set updated_at = now() where id = $1", [o.convId]);
      return msgId;
    };

    try {
      // Anthropic direto: não gera imagens. Explica, não cobra.
      if (!d.provider.generateImage || !o.available) {
        const msgId = await saveReply(NO_IMAGE_PROVIDER_REPLY, 0);
        send("done", { messageId: msgId, content: NO_IMAGE_PROVIDER_REPLY, credits: 0, sources: null, attachments: [], artifactVersion: null, artifactHtml: null, balance: await engine.balance(wid) });
        return res.end();
      }

      let result: Awaited<ReturnType<NonNullable<LLMProvider["generateImage"]>>> | null = null;
      let failure: unknown = null;
      try {
        result = await d.provider.generateImage({
          model: model.providerModel,
          prompt: o.prompt,
          aspectRatio: o.aspect,
          references: o.references,
          signal: o.abort.signal,
          privacy: o.business,
        });
      } catch (e) {
        failure = e;
      }

      const imgs = result?.images ?? [];
      if (!imgs.length) {
        await engine.release(wid, actionId);
        // o provedor cobrou mas a imagem veio num formato recusado: o custo fica no painel de margem (sem cobrar o cliente)
        if (result?.costUSD) {
          await pool.query(
            `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
             values ($1,$2,'chat',$3,0,0,$4,$5,0,0,$6) on conflict do nothing`,
            [actionId, wid, `image:${model.id}`, result.costUSD, realCostBRL({ mode: "chat", calls: [], toolCostsUSD: result.costUSD }), uid],
          );
        }
        if (failure) req.log.error(failure, "falha na geração de imagem");
        const cancelled = o.abort.signal.aborted;
        const message = cancelled ? CANCELLED_NOTE : "A imagem não pôde ser gerada (o modelo pode ter recusado o pedido). Nenhum crédito foi cobrado.";
        const messageId = await saveFailedReply(req, o.convId, message);
        send("error", { error: cancelled ? "CANCELADO" : "FALHA_NA_IMAGEM", message, messageId });
        return res.end();
      }

      const costUSD = result!.costUSD ?? model.estUSD;
      const usageEvent = { mode: "chat" as const, calls: [], toolCostsUSD: costUSD };
      const settle = await engine.settle(wid, actionId, usageEvent);
      const simulated = d.provider.name === "mock";
      const content =
        (simulated
          ? "**Modo simulado:** esta é uma imagem de exemplo. Com a IA ligada no servidor, a Dohko gera a imagem de verdade.\n\n"
          : "") + imageReply(o.prompt, model, o.aspect, o.edited);
      const msgId = await saveReply(content, settle.charged);
      const saved: { id: string; name: string; kind: "image" }[] = [];
      for (const [i, im] of imgs.entries()) {
        const attId = `att_${randomUUID()}`;
        const ext = im.mime === "image/jpeg" ? "jpg" : im.mime.split("/")[1];
        const name = `dohko-imagem${imgs.length > 1 ? `-${i + 1}` : ""}.${ext}`;
        await pool.query(
          `insert into attachments (id, workspace_id, user_id, message_id, name, mime, kind, size_bytes, data)
           values ($1,$2,$3,$4,$5,$6,'image',$7,$8)`,
          [attId, wid, uid, msgId, name, im.mime, im.data.length, im.data],
        );
        saved.push({ id: attId, name, kind: "image" });
      }
      await pool.query(
        `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
         values ($1,$2,'chat',$3,0,0,$4,$5,$6,$7,$8) on conflict do nothing`,
        [actionId, wid, `image:${model.id}`, costUSD, realCostBRL(usageEvent), settle.charged, settle.writeoff, uid],
      );
      send("done", {
        messageId: msgId,
        content,
        credits: settle.charged,
        sources: null,
        attachments: saved,
        artifactVersion: null,
        artifactHtml: null,
        balance: await engine.balance(wid),
      });
    } catch (e) {
      req.log.error(e, "falha ao fechar a cobrança da imagem");
      const messageId = await saveFailedReply(req, o.convId, INTERNAL_ERROR_NOTE);
      send("error", { error: "ERRO_INTERNO", message: INTERNAL_ERROR_NOTE, messageId });
    }
    res.end();
  };

  // ---------- Enviar mensagem (resposta em streaming via SSE) ----------

  app.post("/api/conversations/:id/messages", async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z
      .object({
        content: z.string().trim().min(1).max(50_000),
        model: z.string().default("auto"),
        attachmentIds: z.array(z.string()).max(5).default([]),
        webSearch: WEB_SEARCH_MODE,
        ...IMAGE_FIELDS,
      })
      .parse(req.body);
    const { wid } = req.session!;
    const conv = await loadConv(req, id);
    const attachments = await loadPending(req, b.attachmentIds);
    const turn = await buildTurn(conv, b.content, b.model, attachments, b.webSearch, { mode: b.image, model: b.imageModel, aspect: b.aspectRatio });
    const model = catalog.get(turn.modelId)!;
    const actionId = `act_${randomUUID()}`;
    const ws = await pool.query(
      "select w.plan_id, m.monthly_credit_limit from workspaces w join memberships m on m.workspace_id = w.id where w.id = $1 and m.user_id = $2",
      [wid, req.session!.uid],
    );
    const business = isBusinessPlan(ws.rows[0]?.plan_id);

    // Business: limite mensal de créditos por pessoa, definido pelo dono
    const limit = business ? (ws.rows[0].monthly_credit_limit as number | null) : null;
    if (limit != null) {
      const used = Number((await pool.query(MONTH_USAGE_SQL, [wid, req.session!.uid])).rows[0].used);
      if (used + turn.expected > limit) {
        return reply.code(402).send({ error: "LIMITE_DO_MEMBRO", limit, used: Math.round(used * 100) / 100, needed: turn.expected });
      }
    }

    // 1. reserva antes de chamar o modelo (402 se faltar saldo). Sem provedor de imagem não há o que reservar.
    await engine.grantDaily(wid);
    if (turn.reserve > 0) {
      try {
        await engine.reserve(wid, actionId, turn.kind, turn.reserve);
      } catch (e) {
        if (!(e instanceof InsufficientCreditsError)) throw e;
        // sem saldo para a folga, mas com saldo para o custo esperado: reserva o que há
        if (e.available >= turn.expected) {
          await engine.reserve(wid, actionId, turn.kind, e.available);
        } else {
          return reply.code(402).send({ error: "SALDO_INSUFICIENTE", needed: turn.expected, available: e.available });
        }
      }
    }

    const userMsgId = `msg_${randomUUID()}`;
    await pool.query("insert into messages (id, conversation_id, role, content) values ($1,$2,'user',$3)", [userMsgId, id, b.content]);
    await pool.query("update conversations set updated_at = now() where id = $1", [id]);
    if (attachments.length) await pool.query("update attachments set message_id = $1 where id = any($2)", [userMsgId, attachments.map((a) => a.id)]);
    if (conv.title === "Nova conversa" || conv.title === "Novo app") {
      const title = b.content.replace(/\s+/g, " ").slice(0, 60);
      await pool.query("update conversations set title = $2 where id = $1", [id, title]);
    }

    // 2. abre o stream
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const abort = new AbortController();
    // comentário SSE a cada 15 s enquanto o modelo pensa: proxies e navegadores não derrubam a conexão
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(": ping\n\n");
    }, 15_000);
    res.on("close", () => {
      clearInterval(ping);
      if (!res.writableEnded) abort.abort();
    });
    res.on("finish", () => clearInterval(ping));

    if (turn.image) {
      await runImage({ req, res, send, abort, wid, convId: id, prompt: b.content, actionId, business, expected: turn.expected, ...turn.image });
      return;
    }

    send("meta", { model: { id: model.id, label: model.label, vendor: model.vendor }, reason: turn.reason, expected: turn.expected, privacy: business, webSearch: turn.web });

    let output = "";
    let usage: StreamResult | null = null;
    let failure: unknown = null;
    try {
      usage = await d.provider.stream(
        {
          model: model.providerModel,
          messages: turn.messages,
          maxTokens: LIMITS[turn.kind].maxTokens,
          signal: abort.signal,
          privacy: business,
          webSearch: turn.web,
        },
        (t) => {
          output += t;
          send("delta", { t });
        },
      );
    } catch (e) {
      failure = e;
    }

    // 3. cobra o real (ou libera se nada foi gerado)
    let savedReply = false;
    try {
      if (!output) {
        await engine.release(wid, actionId);
        // sem texto nenhum, com ou sem erro: a tela precisa saber (senão fica "pensando" sem resposta)
        if (failure) req.log.error(failure, "falha no provedor");
        else req.log.warn({ model: model.id }, "provedor terminou sem texto");
        const cancelled = abort.signal.aborted;
        const message = cancelled ? CANCELLED_NOTE : FAILED_NOTE;
        const messageId = await saveFailedReply(req, id, message);
        send("error", { error: cancelled ? "CANCELADO" : "FALHA_NO_MODELO", message, messageId });
        return res.end();
      }

      const u: StreamResult = usage ?? { inputTokens: turn.inputTokens, outputTokens: approxTokens(output) };
      // o pedido pode ter caído num modelo de reserva (fornecedor fora do ar): cobra e registra o que respondeu
      const served = servedModel(u, model);
      // busca na web: no OpenRouter o custo já vem em costUSD; na Anthropic entra como custo de ferramenta
      const usageEvent = {
        mode: turn.kind,
        calls: [{ model: served.id, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUSD: u.costUSD }],
        toolCostsUSD: u.webSearchCostUSD ?? 0,
      };
      const searches = u.webSearches ?? 0;
      const sources = turn.web && u.sources?.length ? u.sources : null;
      const settle = await engine.settle(wid, actionId, usageEvent);

      let artifactVersion: number | null = null;
      let html: string | null = null;
      if (turn.kind === "build") {
        html = extractHtml(output);
        if (html) {
          const r = await pool.query(
            "update conversations set artifact_html = $2, artifact_version = artifact_version + 1 where id = $1 returning artifact_version",
            [id, html],
          );
          artifactVersion = r.rows[0].artifact_version;
        }
      }
      const stored = turn.kind === "build" ? stripHtmlBlock(output, artifactVersion) : output;
      const msgId = `msg_${randomUUID()}`;
      savedReply = true;
      await pool.query("insert into messages (id, conversation_id, role, content, model, credits, sources) values ($1,$2,'assistant',$3,$4,$5,$6)", [
        msgId,
        id,
        stored,
        served.id,
        settle.charged,
        sources ? JSON.stringify(sources) : null,
      ]);
      await pool.query("update conversations set updated_at = now() where id = $1", [id]);
      // tool_cost_usd: custo das buscas (informativo; no OpenRouter já está somado no custo real)
      await pool.query(
        `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`,
        [
          actionId,
          wid,
          turn.kind,
          `${turn.kind}:${served.id}${turn.web ? ":web" : ""}`,
          u.inputTokens,
          u.outputTokens,
          searches * (d.provider.webSearchUSD ?? 0),
          realCostBRL(usageEvent),
          settle.charged,
          settle.writeoff,
          req.session!.uid,
        ],
      );

      send("done", {
        messageId: msgId,
        content: stored,
        credits: settle.charged,
        sources,
        artifactVersion,
        artifactHtml: html,
        partial: !!failure,
        modelLabel: served.id === model.id ? undefined : served.label,
        balance: await engine.balance(wid),
      });
    } catch (e) {
      req.log.error(e, "falha ao fechar a cobrança");
      // o texto que chegou não se perde: fica no histórico com o aviso
      const messageId = savedReply ? null : await saveFailedReply(req, id, output ? `${output}\n\n_${INTERNAL_ERROR_NOTE}_` : INTERNAL_ERROR_NOTE, !!output);
      send("error", { error: "ERRO_INTERNO", message: INTERNAL_ERROR_NOTE, messageId });
    }
    res.end();
  });

  // ---------- Correção automática grátis (erro na prévia do app) ----------
  // A prévia avisa que o app quebrou; a Dohko conserta sem cobrar créditos. Uma tentativa por versão,
  // nunca em cima de uma versão que já veio de correção automática, e no máximo AUTOFIX_DAILY_LIMIT por dia.
  // O custo real fica no painel de margem (action_usage com credits = 0 e task_type "autofix:<modelo>").

  app.post("/api/conversations/:id/autofix", async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z
      .object({
        version: z.number().int().positive(),
        errors: z
          .array(z.object({ message: z.string().trim().min(1).transform((m) => m.slice(0, 500)), line: z.number().int().nonnegative().nullish() }))
          .min(1)
          .transform((list) => list.slice(0, 5)),
      })
      .parse(req.body);
    const { wid, uid } = req.session!;
    const conv = await loadConv(req, id);
    if (conv.kind !== "build") throw err(400, "NAO_E_APP");

    const today = await pool.query(
      "select count(*)::int as n from action_usage where workspace_id = $1 and task_type like 'autofix:%' and created_at > now() - interval '24 hours'",
      [wid],
    );
    if (today.rows[0].n >= AUTOFIX_DAILY_LIMIT) throw err(429, "LIMITE_DE_CORRECOES");

    // reserva a tentativa desta versão (atômico: dois avisos ao mesmo tempo não geram duas correções)
    const claim = await pool.query(
      `update conversations set autofix_attempted_version = artifact_version
       where id = $1 and artifact_version = $2 and artifact_html is not null
         and coalesce(autofix_attempted_version, 0) < artifact_version
         and coalesce(autofix_made_version, 0) <> artifact_version
       returning artifact_html`,
      [id, b.version],
    );
    if (!claim.rowCount) throw err(409, "CORRECAO_JA_FEITA");

    const ws = await pool.query("select plan_id from workspaces where id = $1", [wid]);
    const business = isBusinessPlan(ws.rows[0]?.plan_id);
    const model = catalog.get(catalog.tierDefault.build)!;
    const messages: ChatMsg[] = [
      { role: "system", content: BUILDER_SYSTEM(claim.rows[0].artifact_html) },
      { role: "user", content: autofixRequest(b.errors) },
    ];
    await pool.query("insert into messages (id, conversation_id, role, content) values ($1,$2,'user',$3)", [`msg_${randomUUID()}`, id, autofixUserNote(b.errors)]);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const abort = new AbortController();
    // comentário SSE a cada 15 s enquanto o modelo pensa: proxies e navegadores não derrubam a conexão
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(": ping\n\n");
    }, 15_000);
    res.on("close", () => {
      clearInterval(ping);
      if (!res.writableEnded) abort.abort();
    });
    res.on("finish", () => clearInterval(ping));
    send("meta", { model: { id: model.id, label: model.label, vendor: model.vendor }, reason: "correção automática grátis", expected: 0, privacy: business });

    let output = "";
    let usage: { inputTokens: number; outputTokens: number; costUSD?: number } | null = null;
    let failure: unknown = null;
    try {
      usage = await d.provider.stream(
        { model: model.providerModel, messages, maxTokens: LIMITS.build.maxTokens, signal: abort.signal, privacy: business },
        (t) => {
          output += t;
          send("delta", { t });
        },
      );
    } catch (e) {
      failure = e;
    }

    try {
      if (!output) {
        if (failure) req.log.error(failure, "falha no provedor (correção automática)");
        const message = "Não consegui consertar o app agora. Nenhum crédito foi cobrado.";
        const messageId = await saveFailedReply(req, id, message);
        send("error", { error: abort.signal.aborted ? "CANCELADO" : "FALHA_NO_MODELO", message, messageId });
        return res.end();
      }
      const u: StreamResult = usage ?? { inputTokens: approxInputTokens(messages), outputTokens: approxTokens(output) };
      const served = servedModel(u, model);
      const usageEvent = { mode: "build" as const, calls: [{ model: served.id, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUSD: u.costUSD }] };

      // resposta cortada no meio não vira versão nova (o app ficaria pela metade)
      const html = failure ? null : extractHtml(output);
      let artifactVersion: number | null = null;
      if (html) {
        const r = await pool.query(
          `update conversations set artifact_html = $2, artifact_version = artifact_version + 1, autofix_made_version = artifact_version + 1
           where id = $1 and artifact_version = $3 returning artifact_version`,
          [id, html, b.version],
        );
        artifactVersion = r.rows[0]?.artifact_version ?? null;
      }
      const stored = stripHtmlBlock(output, artifactVersion);
      const msgId = `msg_${randomUUID()}`;
      await pool.query("insert into messages (id, conversation_id, role, content, model, credits) values ($1,$2,'assistant',$3,$4,0)", [msgId, id, stored, served.id]);
      await pool.query("update conversations set updated_at = now() where id = $1", [id]);
      await pool.query(
        `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
         values ($1,$2,'build',$3,$4,$5,0,$6,0,0,$7)`,
        [`act_${randomUUID()}`, wid, `autofix:${served.id}`, u.inputTokens, u.outputTokens, realCostBRL(usageEvent), uid],
      );
      send("done", {
        messageId: msgId,
        content: stored,
        credits: 0,
        artifactVersion,
        artifactHtml: artifactVersion ? html : null,
        partial: !!failure,
        balance: await engine.balance(wid),
      });
    } catch (e) {
      req.log.error(e, "falha ao salvar a correção automática");
      send("error", { error: "ERRO_INTERNO" });
    }
    res.end();
  });

  // ---------- Anexos ----------

  app.post("/api/uploads", async (req, reply) => {
    const file = await req.file();
    if (!file) throw err(400, "ARQUIVO_AUSENTE");
    let buf: Buffer;
    try {
      buf = await file.toBuffer();
    } catch {
      throw err(413, "ARQUIVO_MAIOR_QUE_25MB");
    }
    let ex;
    try {
      ex = await extract(buf, file.filename, file.mimetype, { scannedPdfAsImages: true });
    } catch (e) {
      if (e instanceof UploadError) throw err(e.statusCode, e.message);
      throw e;
    }
    const id = `att_${randomUUID()}`;
    // imagem: a original ou a versão reduzida; PDF escaneado: data = primeira página (miniatura), pages = todas
    const data = ex.kind === "image" ? (ex.data ?? buf) : null;
    await pool.query(
      `insert into attachments (id, workspace_id, user_id, name, mime, kind, size_bytes, text_content, data, pages, truncated)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, req.session!.wid, req.session!.uid, file.filename.slice(0, 200), ex.mime, ex.kind, buf.length, ex.text, data, ex.pages ?? null, ex.truncated],
    );
    return reply
      .code(201)
      .send({ id, name: file.filename, kind: ex.kind, size: buf.length, chars: ex.text?.length ?? 0, truncated: ex.truncated, pages: ex.pages?.length ?? 0 });
  });

  app.get("/api/attachments/:id", async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const r = await pool.query("select mime, kind, data, name from attachments where id = $1 and workspace_id = $2", [id, req.session!.wid]);
    if (!r.rowCount || r.rows[0].kind !== "image") throw err(404, "ANEXO_NAO_ENCONTRADO");
    return reply
      .header("content-type", r.rows[0].mime)
      .header("cache-control", "private, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .send(r.rows[0].data);
  });

  // ---------- Publicação de apps ----------

  app.post("/api/conversations/:id/publish", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const c = await loadConv(req, id);
    if (c.kind !== "build" || !c.artifact_html) throw err(400, "NADA_PARA_PUBLICAR");
    // hospedagem paga: sem assinatura ativa, o front leva para o checkout (POST /hosting/checkout)
    if (!hostingActive(c)) throw err(402, "HOSPEDAGEM_NECESSARIA");
    const slug = c.published_slug ?? `${slugify(c.title)}-${randomUUID().slice(0, 6)}`;
    await pool.query(
      "update conversations set published_slug = $2, published_html = artifact_html, published_version = artifact_version, published_at = now() where id = $1",
      [id, slug],
    );
    await audit(pool, req.session!.wid, req.session!.uid, c.published_slug ? "app.republish" : "app.publish", c.title, { slug, version: c.artifact_version });
    return { slug, url: `/p/${slug}`, version: c.artifact_version };
  });

  app.delete("/api/conversations/:id/publish", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const c = await loadConv(req, id);
    await pool.query("update conversations set published_slug = null, published_html = null, published_version = null, published_at = null where id = $1", [id]);
    await audit(pool, req.session!.wid, req.session!.uid, "app.unpublish", c.title, { slug: c.published_slug });
    return { ok: true };
  });

  // ---------- Apps hospedados na Dohko e download pago do código ----------
  // Publicar e usar dentro da Dohko é grátis; baixar o código custa CONFIG.downloadCredits por versão (só créditos pagos).
  // Pagou uma versão: baixar de novo e ver o código dela não cobra outra vez.

  const downloadUnlocked = async (convId: string, version: number) =>
    !!(await pool.query("select 1 from app_downloads where conversation_id = $1 and version = $2", [convId, version])).rowCount;

  async function downloadInfo(c: any) {
    const price = CONFIG.downloadCredits;
    return { price, unlocked: price === 0 || (c.artifact_version > 0 && (await downloadUnlocked(c.id, c.artifact_version))) };
  }

  function hostingInfo(c: any) {
    return {
      priceBRL: CONFIG.hostingMonthlyBRL,
      active: hostingActive(c),
      until: CONFIG.hostingMonthlyBRL > 0 ? (c.hosting_paid_until ?? null) : null,
      renews: !!c.hosting_subscription_id && !c.hosting_canceled,
      // app publicado antes da cobrança: período de cortesia, ainda sem assinatura
      trial: CONFIG.hostingMonthlyBRL > 0 && !c.hosting_subscription_id && !!c.hosting_paid_until,
    };
  }

  app.post("/api/conversations/:id/hosting/checkout", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const c = await loadConv(req, id);
    if (c.kind !== "build" || !c.artifact_html) throw err(400, "NADA_PARA_PUBLICAR");
    return { url: await createHostingCheckout(d.billing(), req.session!.wid, id, c.title) };
  });

  app.delete("/api/conversations/:id/hosting", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const c = await loadConv(req, id);
    if (!c.hosting_subscription_id || c.hosting_canceled) throw err(400, "SEM_HOSPEDAGEM_ATIVA");
    await cancelHosting(d.billing(), c.hosting_subscription_id);
    await pool.query("update conversations set hosting_canceled = true where id = $1", [id]);
    await audit(pool, req.session!.wid, req.session!.uid, "hosting.cancel", c.title);
    return { ok: true, until: c.hosting_paid_until };
  });

  app.get("/api/apps", async (req) => {
    const r = await pool.query(
      `select c.id, c.title, c.published_slug as slug, c.published_version, c.artifact_version, c.published_at, c.updated_at,
              c.hosting_paid_until, c.hosting_subscription_id, c.hosting_canceled,
              (select count(*)::int from app_records r where r.conversation_id = c.id and r.env = 'live') as records
       from conversations c
       where c.workspace_id = $1 and c.user_id = $2 and c.kind = 'build' and c.published_slug is not null
       order by c.published_at desc`,
      [req.session!.wid, req.session!.uid],
    );
    return {
      hostingPriceBRL: CONFIG.hostingMonthlyBRL,
      apps: r.rows.map((x) => ({
      ...hostingInfoFields(x),
      id: x.id,
      title: x.title,
      slug: x.slug,
      url: `/p/${x.slug}`,
      publishedVersion: x.published_version,
      currentVersion: x.artifact_version,
      publishedAt: x.published_at,
      records: x.records,
    })),
    };
  });
  const hostingInfoFields = (x: any) => {
    const h = hostingInfo(x);
    return { hostingActive: h.active, hostingUntil: h.until, hostingRenews: h.renews, hostingTrial: h.trial };
  };

  // ---------- Envio do código para o GitHub (pago por versão, como o download) ----------
  const githubUnlocked = async (convId: string, version: number) =>
    !!(await pool.query("select 1 from app_github_exports where conversation_id = $1 and version = $2", [convId, version])).rowCount;

  async function githubInfo(c: any) {
    const price = CONFIG.githubCredits;
    const last = (await pool.query("select repo from app_github_exports where conversation_id = $1 order by created_at desc limit 1", [c.id])).rows[0];
    return { price, unlocked: price === 0 || (c.artifact_version > 0 && (await githubUnlocked(c.id, c.artifact_version))), lastRepo: last?.repo ?? null };
  }

  app.post("/api/conversations/:id/github", async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z
      .object({
        token: z.string().trim().min(20).max(255).regex(/^[A-Za-z0-9_]+$/),
        repo: z.string().trim().max(140).regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/),
        branch: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._\/-]+$/).refine((v) => !v.includes("..")).default("main"),
        path: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9._\/-]+$/).refine((v) => !v.includes("..") && !v.startsWith("/")).default("index.html"),
      })
      .parse(req.body);
    const { wid, uid } = req.session!;
    const c = await loadConv(req, id);
    if (c.kind !== "build" || !c.artifact_html || !c.artifact_version) throw err(400, "NADA_PARA_ENVIAR");
    const version: number = c.artifact_version;
    const price = CONFIG.githubCredits;
    const paid = price === 0 || (await githubUnlocked(id, version));
    const actionId = `gh_${id}_v${version}`;
    if (!paid) {
      const ws = await pool.query(
        "select w.plan_id, m.monthly_credit_limit from workspaces w join memberships m on m.workspace_id = w.id where w.id = $1 and m.user_id = $2",
        [wid, uid],
      );
      const limit = isBusinessPlan(ws.rows[0]?.plan_id) ? (ws.rows[0].monthly_credit_limit as number | null) : null;
      if (limit != null) {
        const used = Number((await pool.query(MONTH_USAGE_SQL, [wid, uid])).rows[0].used);
        if (used + price > limit) return reply.code(402).send({ error: "LIMITE_DO_MEMBRO", limit, used: Math.round(used * 100) / 100, needed: price });
      }
      // reserva antes de enviar; se o GitHub recusar, devolve tudo
      try {
        await engine.reserve(wid, actionId, "build", price, true);
      } catch (e) {
        if (!(e instanceof InsufficientCreditsError)) throw e;
        return reply.code(402).send({ error: "SALDO_INSUFICIENTE", needed: price, available: e.available });
      }
    }
    let commitUrl: string | null;
    try {
      ({ commitUrl } = await pushToGithub(d.githubFetch ?? fetch, {
        token: b.token,
        repo: b.repo,
        branch: b.branch,
        path: b.path,
        content: c.artifact_html,
        message: `Dohko IA: ${c.title.slice(0, 80)} (versão ${version})`,
      }));
    } catch (e) {
      if (!paid) await engine.release(wid, actionId);
      throw e;
    }
    let charged = 0;
    if (!paid) {
      charged = (await engine.settleFixed(wid, actionId, price)).charged;
      await pool.query(
        `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
         values ($1,$2,'build','github',0,0,0,0,$3,0,$4) on conflict (action_id) do nothing`,
        [actionId, wid, charged, uid],
      );
    }
    await pool.query(
      `insert into app_github_exports (conversation_id, version, workspace_id, user_id, credits, repo, commit_url) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (conversation_id, version) do update set repo = excluded.repo, commit_url = excluded.commit_url, created_at = now()`,
      [id, version, wid, uid, charged, b.repo, commitUrl],
    );
    await audit(pool, wid, uid, "app.github", c.title, { version, repo: b.repo, credits: charged });
    return { ok: true, commitUrl, version, charged, balance: await engine.balance(wid) };
  });

  app.post("/api/conversations/:id/download", async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { wid, uid } = req.session!;
    const c = await loadConv(req, id);
    if (c.kind !== "build" || !c.artifact_html || !c.artifact_version) throw err(400, "NADA_PARA_BAIXAR");
    const version: number = c.artifact_version;
    const price = CONFIG.downloadCredits;
    let charged = 0;
    if (price > 0 && !(await downloadUnlocked(id, version))) {
      // Business: o download conta no limite mensal da pessoa
      const ws = await pool.query(
        "select w.plan_id, m.monthly_credit_limit from workspaces w join memberships m on m.workspace_id = w.id where w.id = $1 and m.user_id = $2",
        [wid, uid],
      );
      const limit = isBusinessPlan(ws.rows[0]?.plan_id) ? (ws.rows[0].monthly_credit_limit as number | null) : null;
      if (limit != null) {
        const used = Number((await pool.query(MONTH_USAGE_SQL, [wid, uid])).rows[0].used);
        if (used + price > limit) return reply.code(402).send({ error: "LIMITE_DO_MEMBRO", limit, used: Math.round(used * 100) / 100, needed: price });
      }
      // ID fixo por versão: dois cliques ao mesmo tempo cobram uma vez só
      const actionId = `dl_${id}_v${version}`;
      try {
        charged = (await engine.chargeFixed(wid, actionId, price)).charged;
      } catch (e) {
        if (!(e instanceof InsufficientCreditsError)) throw e;
        return reply.code(402).send({ error: "SALDO_INSUFICIENTE", needed: price, available: e.available });
      }
      await pool.query(
        "insert into app_downloads (conversation_id, version, workspace_id, user_id, credits) values ($1,$2,$3,$4,$5) on conflict do nothing",
        [id, version, wid, uid, charged],
      );
      if (charged > 0) {
        await pool.query(
          `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
           values ($1,$2,'build','download',0,0,0,0,$3,0,$4) on conflict (action_id) do nothing`,
          [actionId, wid, charged, uid],
        );
      }
      await audit(pool, wid, uid, "app.download", c.title, { version, credits: charged });
    }
    reply.header("cache-control", "no-store");
    return { html: c.artifact_html, filename: `${slugify(c.title)}.html`, version, charged, balance: await engine.balance(wid) };
  });

  // ---------- Business: histórico de auditoria ----------

  app.get("/api/audit", async (req) => {
    if (req.role !== "owner") throw err(403, "SOMENTE_DONO");
    await requireBusiness(req.session!.wid);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const r = await pool.query(
      `select a.id, a.action, a.target, a.meta, a.created_at, u.name as actor_name, u.email as actor_email
       from audit_log a left join users u on u.id = a.actor_user_id
       where a.workspace_id = $1 order by a.created_at desc, a.id desc limit $2`,
      [req.session!.wid, limit],
    );
    return r.rows;
  });

  // ---------- Painel de administração ----------

  app.get("/api/admin/status", async (req) => {
    if (!(await adminLevel(req.session!.uid))) throw err(403, "SOMENTE_ADMIN");
    const items = d.configStatus?.() ?? [];
    return { items, readyToSell: items.filter((i) => i.required).every((i) => i.ok) };
  });

  app.get("/api/admin/stats", async (req) => {
    if (!(await adminLevel(req.session!.uid))) throw err(403, "SOMENTE_ADMIN");
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const since = `now() - make_interval(days => ${days})`;
    const value = CONFIG.creditValueBRL;

    const [totals, byModel, byDay, users, plans, paid] = await Promise.all([
      pool.query(`select count(*)::int as actions, coalesce(sum(credits),0) as credits, coalesce(sum(real_cost_brl),0) as cost,
                         coalesce(sum(writeoff),0) as writeoff, count(distinct workspace_id)::int as active_workspaces
                  from action_usage where created_at > ${since}`),
      pool.query(`select split_part(task_type, ':', 1) as mode, split_part(task_type, ':', 2) as model, count(*)::int as actions,
                         sum(input_tokens)::bigint as input_tokens, sum(output_tokens)::bigint as output_tokens,
                         coalesce(sum(credits),0) as credits, coalesce(sum(real_cost_brl),0) as cost
                  from action_usage where created_at > ${since} and task_type like '%:%'
                  group by 1, 2 order by cost desc`),
      pool.query(`select to_char(date_trunc('day', created_at at time zone 'America/Sao_Paulo'), 'YYYY-MM-DD') as day, count(*)::int as actions,
                         coalesce(sum(credits),0) as credits, coalesce(sum(real_cost_brl),0) as cost
                  from action_usage where created_at > ${since} group by 1 order by 1`),
      pool.query(`select count(*)::int as total, count(*) filter (where created_at > ${since})::int as new from users`),
      pool.query(`select plan_id, count(*)::int as n from workspaces group by 1 order by 2 desc`),
      pool.query(`select coalesce(sum(-l.amount) filter (where b.kind in ('plan','topup','bonus')),0) as paid,
                         coalesce(sum(-l.amount) filter (where b.kind in ('daily_chat','daily_build')),0) as free
                  from credit_ledger l join credit_buckets b on b.id = l.bucket_id
                  where l.type = 'debit' and l.created_at > ${since}`),
    ]);

    const t = totals.rows[0];
    const revenue = t.credits * value;
    const mrr = plans.rows.reduce((s, p) => s + (PLANS[p.plan_id]?.priceBRL ?? 0) * p.n, 0);
    return {
      days,
      creditValueBRL: value,
      totals: {
        actions: t.actions,
        credits: t.credits,
        creditsPaid: paid.rows[0].paid,
        creditsFree: paid.rows[0].free,
        revenueNominalBRL: revenue,
        costBRL: t.cost,
        grossMargin: revenue > 0 ? 1 - t.cost / revenue : null,
        writeoffCredits: t.writeoff,
        activeWorkspaces: t.active_workspaces,
      },
      users: users.rows[0],
      plans: plans.rows.map((p) => ({ planId: p.plan_id, name: PLANS[p.plan_id]?.name ?? p.plan_id, workspaces: p.n })),
      mrrBRL: mrr,
      byModel: byModel.rows.map((r) => ({ ...r, input_tokens: Number(r.input_tokens), output_tokens: Number(r.output_tokens), margin: r.credits > 0 ? 1 - r.cost / (r.credits * value) : null })),
      byDay: byDay.rows,
    };
  });

  // ---------- Cobrança ----------

  app.post("/api/billing/checkout", async (req) => {
    if (req.role !== "owner") throw err(403, "SOMENTE_DONO");
    const b = z.object({ planId: z.string() }).parse(req.body);
    return { url: await createPlanCheckout(d.billing(), req.session!.wid, b.planId) };
  });

  app.post("/api/billing/change", async (req) => {
    if (req.role !== "owner") throw err(403, "SOMENTE_DONO");
    const b = z.object({ planId: z.string() }).parse(req.body);
    const r = await changePlan(d.billing(), req.session!.wid, b.planId);
    await audit(pool, req.session!.wid, req.session!.uid, "plan.change_requested", b.planId);
    return r;
  });

  app.post("/api/billing/portal", async (req) => {
    if (req.role !== "owner") throw err(403, "SOMENTE_DONO");
    return { url: await createPortal(d.billing(), req.session!.wid) };
  });

  app.post("/api/billing/topup", async (req) => {
    if (req.role !== "owner") throw err(403, "SOMENTE_DONO");
    const b = z.object({ credits: z.number().int() }).parse(req.body);
    return { url: await createTopupCheckout(d.billing(), req.session!.wid, b.credits) };
  });

  await expertRoutes(app, { pool, catalog });
  await skillRoutes(app, { pool });
  await appDataOwnerRoutes(app, { pool });
  await teamRoutes(app, { pool, setSession, monthUsageSql: MONTH_USAGE_SQL });
  await collaboratorRoutes(app, { pool, superAdmins: admins });
  await ssoRoutes(app, {
    pool,
    providers: d.ssoProviders ?? [],
    appUrl: d.appUrl ?? "",
    sessionSecret: d.sessionSecret,
    secureCookies: d.secureCookies,
    setSession,
  });
}
