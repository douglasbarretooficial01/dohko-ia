import { randomBytes, randomUUID } from "node:crypto";
import { generateTempPassword, hashPassword } from "../auth.js";
import { ssoRequiredFor } from "./sso.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import { isBusinessPlan } from "../credits/plans.js";

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
export const INVITE_TTL_DAYS = 7;
export const TEMP_PASSWORD_TTL_DAYS = 7;
export const MAX_PEOPLE_PER_BATCH = 50;
/** Contas novas com senha provisória por equipe a cada 24h (evita uso da Dohko para criar contas em massa). */
export const MAX_PEOPLE_PER_DAY = 200;

/** Valida um convite e devolve o workspace e o papel. Lança erro se inválido. */
export async function checkInvite(db: pg.Pool | pg.PoolClient, token: string) {
  const r = await db.query(
    `select i.workspace_id, i.role, i.expires_at, i.used_by, w.name as workspace_name, u.name as inviter
     from workspace_invites i join workspaces w on w.id = i.workspace_id join users u on u.id = i.created_by
     where i.token = $1`,
    [token],
  );
  if (!r.rowCount) throw err(404, "CONVITE_INVALIDO");
  const i = r.rows[0];
  if (i.used_by) throw err(410, "CONVITE_JA_USADO");
  if (new Date(i.expires_at) < new Date()) throw err(410, "CONVITE_EXPIRADO");
  return i as { workspace_id: string; role: "owner" | "member"; workspace_name: string; inviter: string };
}

/** Coloca o usuário no workspace do convite e marca o convite como usado (idempotente para quem já é membro). */
export async function acceptInvite(db: pg.Pool | pg.PoolClient, token: string, userId: string) {
  const i = await checkInvite(db, token);
  await db.query("insert into memberships (user_id, workspace_id, role) values ($1,$2,$3) on conflict do nothing", [userId, i.workspace_id, i.role]);
  await db.query("update workspace_invites set used_by = $2, used_at = now() where token = $1", [token, userId]);
  await audit(db, i.workspace_id, userId, "member.join", null, { via: "convite", role: i.role });
  return i.workspace_id;
}

export async function teamRoutes(
  app: FastifyInstance,
  d: { pool: pg.Pool; setSession: (reply: FastifyReply, uid: string, wid: string) => void; monthUsageSql: string },
) {
  const { pool } = d;
  const ownerOnly = (role?: string) => {
    if (role !== "owner") throw err(403, "SOMENTE_DONO");
  };

  // público: mostra de quem é o convite antes de cadastrar/entrar
  app.get("/api/invites/:token", async (req) => {
    const { token } = z.object({ token: z.string() }).parse(req.params);
    const i = await checkInvite(pool, token);
    return { workspaceName: i.workspace_name, inviter: i.inviter };
  });

  app.post("/api/team/accept", async (req, reply) => {
    const { token } = z.object({ token: z.string() }).parse(req.body);
    const wid = await acceptInvite(pool, token, req.session!.uid);
    d.setSession(reply, req.session!.uid, wid);
    return { workspaceId: wid };
  });

  app.get("/api/team", async (req) => {
    const { wid } = req.session!;
    const members = await pool.query(
      `select u.id, u.name, u.email, m.role, m.created_at as joined_at, m.monthly_credit_limit as credit_limit,
              u.must_change_password as pending, u.temp_password_expires_at as temp_expires_at
       from memberships m join users u on u.id = m.user_id
       where m.workspace_id = $1 order by m.created_at`,
      [wid],
    );
    const business = isBusinessPlan((await pool.query("select plan_id from workspaces where id = $1", [wid])).rows[0]?.plan_id);
    if (business && req.role === "owner") {
      for (const m of members.rows) m.used_this_month = Number((await pool.query(d.monthUsageSql, [wid, m.id])).rows[0].used);
    }
    const invites =
      req.role === "owner"
        ? (
            await pool.query(
              "select token, role, expires_at, created_at from workspace_invites where workspace_id = $1 and used_by is null and expires_at > now() order by created_at desc",
              [wid],
            )
          ).rows
        : [];
    return { role: req.role, business, members: members.rows, invites };
  });

  app.post("/api/team/invites", async (req, reply) => {
    ownerOnly(req.role);
    const { role } = z.object({ role: z.enum(["member", "owner"]).default("member") }).parse(req.body ?? {});
    const token = randomBytes(18).toString("base64url");
    await pool.query("insert into workspace_invites (token, workspace_id, created_by, role, expires_at) values ($1,$2,$3,$4, now() + make_interval(days => $5))", [
      token,
      req.session!.wid,
      req.session!.uid,
      role,
      INVITE_TTL_DAYS,
    ]);
    await audit(pool, req.session!.wid, req.session!.uid, "invite.create", null, { role });
    return reply.code(201).send({ token, path: `/?convite=${token}`, role, expiresInDays: INVITE_TTL_DAYS });
  });

  // Cadastro direto com senha provisória (uma pessoa ou uma lista). A senha só aparece nesta resposta:
  // no banco fica apenas o hash. No primeiro acesso a pessoa é obrigada a criar a própria senha.
  app.post("/api/team/people", async (req, reply) => {
    ownerOnly(req.role);
    const { people, role } = z
      .object({
        people: z
          .array(z.object({ name: z.string().trim().min(2).max(80), email: z.string().trim().toLowerCase().email() }))
          .min(1)
          .max(MAX_PEOPLE_PER_BATCH),
        role: z.enum(["member", "owner"]).default("member"),
      })
      .parse(req.body);
    const { wid, uid } = req.session!;
    const today = await pool.query(
      "select count(*)::int as n from audit_log where workspace_id = $1 and action = 'member.create' and created_at > now() - interval '24 hours'",
      [wid],
    );
    if (today.rows[0].n + people.length > MAX_PEOPLE_PER_DAY) throw err(429, "LIMITE_DIARIO_DE_CADASTROS");
    type Result = { name: string; email: string; status: "criado" | "adicionado" | "ja_e_membro" | "use_login_corporativo" | "repetido"; password?: string; expiresAt?: string };
    const results: Result[] = [];
    const seen = new Set<string>();
    for (const p of people) {
      if (seen.has(p.email)) {
        results.push({ ...p, status: "repetido" });
        continue;
      }
      seen.add(p.email);
      if (await ssoRequiredFor(pool, p.email)) {
        results.push({ ...p, status: "use_login_corporativo" });
        continue;
      }
      const existing = await pool.query("select id, name from users where email = $1", [p.email]);
      if (existing.rowCount) {
        // quem já tem conta entra com a senha dela; nunca trocamos a senha de uma conta existente
        const ins = await pool.query("insert into memberships (user_id, workspace_id, role) values ($1,$2,$3) on conflict do nothing", [
          existing.rows[0].id,
          wid,
          role,
        ]);
        if (ins.rowCount) await audit(pool, wid, uid, "member.add", p.email, { role, conta: "existente" });
        results.push({ name: existing.rows[0].name, email: p.email, status: ins.rowCount ? "adicionado" : "ja_e_membro" });
        continue;
      }
      const password = generateTempPassword();
      const id = `usr_${randomUUID()}`;
      const c = await pool.connect();
      try {
        await c.query("begin");
        const u = await c.query(
          `insert into users (id, name, email, password_hash, must_change_password, temp_password_expires_at)
           values ($1, $2, $3, $4, true, now() + make_interval(days => $5)) returning temp_password_expires_at`,
          [id, p.name, p.email, await hashPassword(password), TEMP_PASSWORD_TTL_DAYS],
        );
        await c.query("insert into memberships (user_id, workspace_id, role) values ($1,$2,$3)", [id, wid, role]);
        await audit(c, wid, uid, "member.create", p.email, { role, senha: "provisoria" });
        await c.query("commit");
        results.push({ ...p, status: "criado", password, expiresAt: u.rows[0].temp_password_expires_at });
      } catch (e) {
        await c.query("rollback");
        throw e;
      } finally {
        c.release();
      }
    }
    return reply.code(201).header("cache-control", "no-store").send({ results, expiresInDays: TEMP_PASSWORD_TTL_DAYS });
  });

  // Nova senha provisória: só para quem ainda não fez o primeiro acesso (nunca para quem já criou a própria senha)
  app.post("/api/team/members/:userId/temp-password", async (req, reply) => {
    ownerOnly(req.role);
    const { userId } = z.object({ userId: z.string() }).parse(req.params);
    const { wid, uid } = req.session!;
    const m = await pool.query(
      "select u.email, u.must_change_password from memberships m join users u on u.id = m.user_id where m.user_id = $1 and m.workspace_id = $2",
      [userId, wid],
    );
    if (!m.rowCount) throw err(404, "MEMBRO_NAO_ENCONTRADO");
    if (!m.rows[0].must_change_password) throw err(409, "PESSOA_JA_CRIOU_A_SENHA");
    const password = generateTempPassword();
    const u = await pool.query(
      `update users set password_hash = $2, password_changed_at = $4, temp_password_expires_at = now() + make_interval(days => $3)
       where id = $1 and must_change_password returning temp_password_expires_at`,
      [userId, await hashPassword(password), TEMP_PASSWORD_TTL_DAYS, new Date()],
    );
    if (!u.rowCount) throw err(409, "PESSOA_JA_CRIOU_A_SENHA");
    await audit(pool, wid, uid, "member.temp_password", m.rows[0].email);
    return reply.header("cache-control", "no-store").send({ email: m.rows[0].email, password, expiresAt: u.rows[0].temp_password_expires_at });
  });

  app.delete("/api/team/invites/:token", async (req) => {
    ownerOnly(req.role);
    const { token } = z.object({ token: z.string() }).parse(req.params);
    const r = await pool.query("delete from workspace_invites where token = $1 and workspace_id = $2 and used_by is null", [token, req.session!.wid]);
    if (r.rowCount) await audit(pool, req.session!.wid, req.session!.uid, "invite.revoke");
    return { ok: true };
  });

  app.delete("/api/team/members/:userId", async (req) => {
    ownerOnly(req.role);
    const { userId } = z.object({ userId: z.string() }).parse(req.params);
    if (userId === req.session!.uid) throw err(400, "NAO_PODE_REMOVER_A_SI_MESMO");
    const u = await pool.query("select email from users where id = $1", [userId]);
    const r = await pool.query("delete from memberships where user_id = $1 and workspace_id = $2", [userId, req.session!.wid]);
    if (!r.rowCount) throw err(404, "MEMBRO_NAO_ENCONTRADO");
    await audit(pool, req.session!.wid, req.session!.uid, "member.remove", u.rows[0]?.email);
    return { ok: true };
  });

  // Business: limite mensal de créditos por pessoa (null = sem limite)
  app.patch("/api/team/members/:userId/limit", async (req) => {
    ownerOnly(req.role);
    const { userId } = z.object({ userId: z.string() }).parse(req.params);
    const { limit } = z.object({ limit: z.number().min(0).max(1_000_000).nullable() }).parse(req.body);
    const ws = await pool.query("select plan_id from workspaces where id = $1", [req.session!.wid]);
    if (!isBusinessPlan(ws.rows[0]?.plan_id)) throw err(403, "RECURSO_DO_BUSINESS");
    const r = await pool.query("update memberships set monthly_credit_limit = $3 where user_id = $1 and workspace_id = $2", [userId, req.session!.wid, limit]);
    if (!r.rowCount) throw err(404, "MEMBRO_NAO_ENCONTRADO");
    const u = await pool.query("select email from users where id = $1", [userId]);
    await audit(pool, req.session!.wid, req.session!.uid, "member.limit", u.rows[0]?.email, { limit });
    return { ok: true, limit };
  });

  app.post("/api/workspaces/switch", async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.body);
    const r = await pool.query("select 1 from memberships where user_id = $1 and workspace_id = $2", [req.session!.uid, workspaceId]);
    if (!r.rowCount) throw err(404, "WORKSPACE_NAO_ENCONTRADO");
    d.setSession(reply, req.session!.uid, workspaceId);
    return { workspaceId };
  });
}
