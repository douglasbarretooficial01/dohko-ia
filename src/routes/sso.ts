import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import { isBusinessPlan } from "../credits/plans.js";
import { acceptInvite, checkInvite } from "./team.js";

/**
 * Login corporativo (OIDC, fluxo de código com PKCE) com Google Workspace e Microsoft 365.
 *
 * Segurança:
 * - O token de identidade vem direto do endpoint de token do provedor (TLS, com client_secret e
 *   code_verifier), por isso as declarações são confiáveis sem checar a assinatura (OIDC Core 3.1.3.7).
 * - Só aceita e-mail comprovado: Google exige email_verified; Microsoft usa o UPN da conta corporativa
 *   (preferred_username), que o Entra ID só permite em domínios verificados do tenant; contas pessoais
 *   da Microsoft são recusadas.
 * - Um workspace só reivindica um domínio que o dono comprovou entrando pelo login corporativo dele.
 */

export interface SsoProviderConfig {
  id: "google" | "microsoft";
  label: string;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
}

export function ssoProvidersFromEnv(env: Partial<Record<"GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "MICROSOFT_CLIENT_ID" | "MICROSOFT_CLIENT_SECRET", string>>): SsoProviderConfig[] {
  const out: SsoProviderConfig[] = [];
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    out.push({
      id: "google",
      label: "Google",
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scope: "openid email profile",
    });
  }
  if (env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET) {
    out.push({
      id: "microsoft",
      label: "Microsoft",
      clientId: env.MICROSOFT_CLIENT_ID,
      clientSecret: env.MICROSOFT_CLIENT_SECRET,
      authorizeUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
      scope: "openid email profile",
    });
  }
  return out;
}

/** Domínios de e-mail pessoal: nunca podem ser reivindicados por um workspace. */
export const PUBLIC_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.com.br",
  "icloud.com", "me.com", "bol.com.br", "uol.com.br", "terra.com.br", "ig.com.br", "proton.me", "protonmail.com",
]);
const MS_CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const COOKIE = "dohko_sso";

const b64u = (b: Buffer) => b.toString("base64url");
const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";

class SsoError extends Error {}

export interface SsoIdentity {
  sub: string;
  email: string;
  name: string;
  /** Domínio corporativo comprovado (null para contas pessoais). */
  domain: string | null;
}

/** Extrai uma identidade confiável das declarações do token, ou explica por que recusou. */
export function identityFromClaims(provider: SsoProviderConfig["id"], c: Record<string, any>): SsoIdentity {
  if (!c.sub) throw new SsoError("TOKEN_SEM_SUB");
  if (provider === "google") {
    if (!c.email || c.email_verified !== true) throw new SsoError("EMAIL_NAO_VERIFICADO");
    const email = String(c.email).toLowerCase();
    // hd só existe em contas do Google Workspace e é o domínio da organização
    const domain = c.hd && domainOf(email) === String(c.hd).toLowerCase() ? String(c.hd).toLowerCase() : null;
    return { sub: String(c.sub), email, name: c.name || email, domain };
  }
  if (c.tid === MS_CONSUMER_TENANT) throw new SsoError("CONTA_PESSOAL_MICROSOFT");
  const upn = String(c.preferred_username || "").toLowerCase();
  if (!upn.includes("@")) throw new SsoError("EMAIL_NAO_VERIFICADO");
  return { sub: `${c.tid}:${c.sub}`, email: upn, name: c.name || upn, domain: domainOf(upn) };
}

function decodeJwtPayload(jwt: string) {
  const part = jwt.split(".")[1];
  if (!part) throw new SsoError("TOKEN_INVALIDO");
  return JSON.parse(Buffer.from(part, "base64url").toString());
}

export async function ssoRoutes(
  app: FastifyInstance,
  d: {
    pool: pg.Pool;
    providers: SsoProviderConfig[];
    appUrl: string;
    sessionSecret: string;
    secureCookies: boolean;
    setSession: (reply: FastifyReply, uid: string, wid: string) => void;
  },
) {
  const { pool } = d;
  const base = d.appUrl.replace(/\/$/, "");
  const find = (id: string) => d.providers.find((p) => p.id === id);
  const sign = (payload: string) => createHmac("sha256", d.sessionSecret).update(`sso:${payload}`).digest("base64url");
  const fail = (reply: FastifyReply, code: string) => reply.code(302).header("location", `${base}/?sso_erro=${encodeURIComponent(code)}`).send();

  app.get("/api/auth/sso/providers", async () => d.providers.map((p) => ({ id: p.id, label: p.label })));

  app.get("/api/auth/sso/:provider/start", async (req, reply) => {
    const { provider } = z.object({ provider: z.string() }).parse(req.params);
    const { invite } = z.object({ invite: z.string().max(100).optional() }).parse(req.query);
    const p = find(provider);
    if (!p) return fail(reply, "PROVEDOR_NAO_CONFIGURADO");
    const state = b64u(randomBytes(24));
    const verifier = b64u(randomBytes(32));
    const payload = b64u(Buffer.from(JSON.stringify({ state, verifier, invite: invite ?? null, provider, exp: Date.now() + 10 * 60_000 })));
    reply.setCookie(COOKIE, `${payload}.${sign(payload)}`, { path: "/api/auth/sso", httpOnly: true, sameSite: "lax", secure: d.secureCookies, maxAge: 600 });
    const url = new URL(p.authorizeUrl);
    url.search = new URLSearchParams({
      client_id: p.clientId,
      redirect_uri: `${base}/api/auth/sso/${p.id}/callback`,
      response_type: "code",
      scope: p.scope,
      state,
      code_challenge: b64u(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return reply.code(302).header("location", url.toString()).send();
  });

  app.get("/api/auth/sso/:provider/callback", async (req, reply) => {
    const { provider } = z.object({ provider: z.string() }).parse(req.params);
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(req.query);
    const p = find(provider);
    reply.clearCookie(COOKIE, { path: "/api/auth/sso" });
    if (!p) return fail(reply, "PROVEDOR_NAO_CONFIGURADO");
    if (q.error) return fail(reply, "LOGIN_CANCELADO");

    // confere o estado (protege contra CSRF e troca de sessão)
    const raw = req.cookies[COOKIE] ?? "";
    const [payload, sig] = raw.split(".");
    if (!payload || !sig) return fail(reply, "SESSAO_DE_LOGIN_EXPIRADA");
    const a = Buffer.from(sig);
    const b = Buffer.from(sign(payload));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return fail(reply, "SESSAO_DE_LOGIN_EXPIRADA");
    const st = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (st.exp < Date.now() || st.provider !== provider || !q.state || st.state !== q.state || !q.code) return fail(reply, "SESSAO_DE_LOGIN_EXPIRADA");

    let id: SsoIdentity;
    try {
      const tr = await fetch(p.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: q.code,
          redirect_uri: `${base}/api/auth/sso/${p.id}/callback`,
          client_id: p.clientId,
          client_secret: p.clientSecret,
          code_verifier: st.verifier,
        }),
      });
      if (!tr.ok) throw new SsoError("FALHA_NO_PROVEDOR");
      const tokens = await tr.json();
      if (!tokens.id_token) throw new SsoError("FALHA_NO_PROVEDOR");
      id = identityFromClaims(p.id, decodeJwtPayload(tokens.id_token));
    } catch (e) {
      req.log.warn(e, "login corporativo recusado");
      return fail(reply, e instanceof SsoError ? e.message : "FALHA_NO_PROVEDOR");
    }

    try {
      const { uid, wid } = await resolveUser(p.id, id, st.invite);
      d.setSession(reply, uid, wid);
      return reply.code(302).header("location", `${base}/`).send();
    } catch (e) {
      req.log.warn(e, "login corporativo: falha ao vincular conta");
      return fail(reply, (e as any).statusCode ? (e as Error).message : "ERRO_INTERNO");
    }
  });

  /** Encontra ou cria a conta, aplica convite e entrada automática por domínio, e escolhe o workspace. */
  async function resolveUser(provider: SsoProviderConfig["id"], id: SsoIdentity, invite: string | null) {
    const c = await pool.connect();
    try {
      await c.query("begin");
      let u = (await c.query("select id, disabled_at from users where sso_provider = $1 and sso_subject = $2", [provider, id.sub])).rows[0];
      u ??= (await c.query("select id, disabled_at from users where email = $1", [id.email])).rows[0];
      if (u?.disabled_at) throw Object.assign(new Error("ACESSO_DESATIVADO"), { statusCode: 403 });
      let uid: string;
      let wid: string | null = null;
      if (u) {
        uid = u.id;
        await c.query("update users set sso_provider = $2, sso_subject = $3, sso_domain = $4 where id = $1", [uid, provider, id.sub, id.domain]);
      } else {
        uid = `usr_${randomUUID()}`;
        // conta só com login corporativo: senha impossível de adivinhar (pode criar uma depois em "Esqueci minha senha")
        await c.query("insert into users (id, name, email, password_hash, sso_provider, sso_subject, sso_domain) values ($1,$2,$3,$4,$5,$6,$7)", [
          uid,
          id.name,
          id.email,
          `sso$${b64u(randomBytes(32))}`,
          provider,
          id.sub,
          id.domain,
        ]);
      }

      if (invite) {
        await checkInvite(c, invite);
        wid = await acceptInvite(c, invite, uid);
      }

      // entrada automática: workspace Business que reivindicou este domínio
      if (id.domain) {
        const ws = (await c.query("select s.workspace_id, w.plan_id from workspace_sso s join workspaces w on w.id = s.workspace_id where s.domain = $1 and s.auto_join", [id.domain])).rows[0];
        if (ws && isBusinessPlan(ws.plan_id)) {
          const added = await c.query("insert into memberships (user_id, workspace_id, role) values ($1,$2,'member') on conflict do nothing", [uid, ws.workspace_id]);
          if (added.rowCount) await audit(c, ws.workspace_id, uid, "member.join", id.email, { via: "login corporativo" });
          wid ??= ws.workspace_id;
        }
      }

      if (!wid) {
        const first = (await c.query("select workspace_id from memberships where user_id = $1 order by created_at limit 1", [uid])).rows[0];
        if (first) wid = first.workspace_id;
        else {
          wid = `ws_${randomUUID()}`;
          await c.query("insert into workspaces (id, name) values ($1,$2)", [wid, id.domain ?? id.name]);
          await c.query("insert into memberships (user_id, workspace_id) values ($1,$2)", [uid, wid]);
        }
      }
      await c.query("commit");
      return { uid, wid: wid! };
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }

  // ---------- Configuração do workspace (dono, Business) ----------

  const ownerBusiness = async (req: any) => {
    if (req.role !== "owner") throw Object.assign(new Error("SOMENTE_DONO"), { statusCode: 403 });
    const w = await pool.query("select plan_id from workspaces where id = $1", [req.session.wid]);
    if (!isBusinessPlan(w.rows[0]?.plan_id)) throw Object.assign(new Error("RECURSO_DO_BUSINESS"), { statusCode: 403 });
  };

  app.get("/api/sso/settings", async (req) => {
    await ownerBusiness(req);
    const me = (await pool.query("select sso_provider, sso_domain from users where id = $1", [req.session!.uid])).rows[0];
    const cfg = (await pool.query("select domain, provider, auto_join, required from workspace_sso where workspace_id = $1", [req.session!.wid])).rows[0] ?? null;
    return {
      providers: d.providers.map((p) => ({ id: p.id, label: p.label })),
      verifiedDomain: me?.sso_domain && !PUBLIC_DOMAINS.has(me.sso_domain) ? me.sso_domain : null,
      verifiedProvider: me?.sso_provider ?? null,
      config: cfg && { domain: cfg.domain, provider: cfg.provider, autoJoin: cfg.auto_join, required: cfg.required },
    };
  });

  app.put("/api/sso/settings", async (req) => {
    await ownerBusiness(req);
    const b = z.object({ autoJoin: z.boolean(), required: z.boolean() }).parse(req.body);
    const me = (await pool.query("select sso_provider, sso_domain from users where id = $1", [req.session!.uid])).rows[0];
    if (!me?.sso_domain || !me.sso_provider) throw Object.assign(new Error("ENTRE_PELO_LOGIN_CORPORATIVO_PRIMEIRO"), { statusCode: 400 });
    if (PUBLIC_DOMAINS.has(me.sso_domain)) throw Object.assign(new Error("DOMINIO_PESSOAL_NAO_PERMITIDO"), { statusCode: 400 });
    const taken = await pool.query("select workspace_id from workspace_sso where domain = $1 and workspace_id <> $2", [me.sso_domain, req.session!.wid]);
    if (taken.rowCount) throw Object.assign(new Error("DOMINIO_JA_USADO"), { statusCode: 409 });
    await pool.query(
      `insert into workspace_sso (workspace_id, domain, provider, auto_join, required) values ($1,$2,$3,$4,$5)
       on conflict (workspace_id) do update set domain = excluded.domain, provider = excluded.provider, auto_join = excluded.auto_join, required = excluded.required`,
      [req.session!.wid, me.sso_domain, me.sso_provider, b.autoJoin, b.required],
    );
    await audit(pool, req.session!.wid, req.session!.uid, "sso.configure", me.sso_domain, { provider: me.sso_provider, ...b });
    return { domain: me.sso_domain, provider: me.sso_provider, ...b };
  });

  app.delete("/api/sso/settings", async (req) => {
    await ownerBusiness(req);
    const r = await pool.query("delete from workspace_sso where workspace_id = $1 returning domain", [req.session!.wid]);
    if (r.rowCount) await audit(pool, req.session!.wid, req.session!.uid, "sso.remove", r.rows[0].domain);
    return { ok: true };
  });
}

/** E-mails de um domínio com login corporativo obrigatório não entram com senha. */
export async function ssoRequiredFor(pool: pg.Pool, email: string) {
  const r = await pool.query(
    "select s.provider from workspace_sso s join workspaces w on w.id = s.workspace_id where s.domain = $1 and s.required",
    [domainOf(email)],
  );
  return r.rowCount ? (r.rows[0].provider as string) : null;
}
