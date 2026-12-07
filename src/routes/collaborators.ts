import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { generateTempPassword, hashPassword } from "../auth.js";
import { audit } from "../audit.js";
import { ssoRequiredFor } from "./sso.js";
import { TEMP_PASSWORD_TTL_DAYS } from "./team.js";

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export type AdminLevel = "super" | "admin" | null;
export type PlatformRole = "admin" | "collaborator";

/**
 * Nível de administração de uma conta:
 * - "super": e-mail em ADMIN_EMAILS (definido no servidor; só ele cadastra colaboradores);
 * - "admin": colaborador com papel admin cadastrado pelo superadmin e ativo (vê o Painel da Dohko);
 * - null: conta comum.
 */
export function adminLevelOf(superAdmins: Set<string>, u: { email: string; platform_role?: string | null; disabled_at?: Date | null }): AdminLevel {
  if (superAdmins.has(u.email.toLowerCase())) return "super";
  if (u.platform_role === "admin" && !u.disabled_at) return "admin";
  return null;
}

/**
 * Colaboradores da Dohko, geridos pelo superadmin no painel, sem mexer no servidor:
 * cria a conta com senha provisória (mesmas regras da Equipe), define o papel e desativa/reativa o acesso.
 * A conta entra como membro do workspace em que o superadmin está.
 */
export async function collaboratorRoutes(app: FastifyInstance, d: { pool: pg.Pool; superAdmins: Set<string> }) {
  const { pool, superAdmins } = d;

  const requireSuper = async (req: FastifyRequest) => {
    const u = await pool.query("select email from users where id = $1", [req.session!.uid]);
    if (!u.rowCount || !superAdmins.has(String(u.rows[0].email).toLowerCase())) throw err(403, "SOMENTE_SUPERADMIN");
  };
  /** Colaborador gerido por aqui (nunca um superadmin nem uma conta que não foi cadastrada como colaborador). */
  const findCollaborator = async (id: string) => {
    const r = await pool.query("select id, email, platform_role, disabled_at, must_change_password from users where id = $1 and platform_role is not null", [id]);
    if (!r.rowCount) throw err(404, "COLABORADOR_NAO_ENCONTRADO");
    if (superAdmins.has(String(r.rows[0].email).toLowerCase())) throw err(400, "NAO_PODE_ALTERAR_SUPERADMIN");
    return r.rows[0] as { id: string; email: string; platform_role: PlatformRole; disabled_at: Date | null; must_change_password: boolean };
  };

  app.get("/api/admin/collaborators", async (req) => {
    await requireSuper(req);
    const r = await pool.query(
      `select id, name, email, platform_role as role, disabled_at, must_change_password as pending, temp_password_expires_at as temp_expires_at, created_at
       from users where platform_role is not null order by created_at`,
    );
    return { collaborators: r.rows, tempPasswordDays: TEMP_PASSWORD_TTL_DAYS };
  });

  app.post("/api/admin/collaborators", async (req, reply) => {
    await requireSuper(req);
    const b = z
      .object({
        name: z.string().trim().min(2).max(80),
        email: z.string().trim().toLowerCase().email(),
        role: z.enum(["admin", "collaborator"]).default("collaborator"),
      })
      .parse(req.body);
    const { wid, uid } = req.session!;
    if (superAdmins.has(b.email)) throw err(400, "NAO_PODE_ALTERAR_SUPERADMIN");

    const existing = await pool.query("select id, name from users where email = $1", [b.email]);
    if (existing.rowCount) {
      // quem já tem conta continua com a senha dela: só ganha o papel e entra no workspace
      const id = existing.rows[0].id as string;
      await pool.query("update users set platform_role = $2, disabled_at = null where id = $1", [id, b.role]);
      await pool.query("insert into memberships (user_id, workspace_id, role) values ($1,$2,'member') on conflict do nothing", [id, wid]);
      await audit(pool, wid, uid, "collaborator.add", b.email, { role: b.role, conta: "existente" });
      return reply.code(201).send({ id, name: existing.rows[0].name, email: b.email, role: b.role, status: "adicionado" });
    }
    if (await ssoRequiredFor(pool, b.email)) throw err(403, "USE_O_LOGIN_CORPORATIVO");

    const password = generateTempPassword();
    const id = `usr_${randomUUID()}`;
    const c = await pool.connect();
    try {
      await c.query("begin");
      const u = await c.query(
        `insert into users (id, name, email, password_hash, must_change_password, temp_password_expires_at, platform_role)
         values ($1, $2, $3, $4, true, now() + make_interval(days => $5), $6) returning temp_password_expires_at`,
        [id, b.name, b.email, await hashPassword(password), TEMP_PASSWORD_TTL_DAYS, b.role],
      );
      await c.query("insert into memberships (user_id, workspace_id, role) values ($1,$2,'member')", [id, wid]);
      await audit(c, wid, uid, "collaborator.create", b.email, { role: b.role, senha: "provisoria" });
      await c.query("commit");
      return reply
        .code(201)
        .header("cache-control", "no-store")
        .send({ id, name: b.name, email: b.email, role: b.role, status: "criado", password, expiresAt: u.rows[0].temp_password_expires_at });
    } catch (e) {
      await c.query("rollback");
      if ((e as { code?: string }).code === "23505") throw err(409, "EMAIL_JA_CADASTRADO"); // cadastro simultâneo
      throw e;
    } finally {
      c.release();
    }
  });

  // Troca o papel e/ou desativa/reativa. Desativar derruba as sessões abertas na hora (o preHandler confere).
  app.patch("/api/admin/collaborators/:id", async (req) => {
    await requireSuper(req);
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z
      .object({ role: z.enum(["admin", "collaborator"]).optional(), active: z.boolean().optional() })
      .refine((x) => x.role !== undefined || x.active !== undefined)
      .parse(req.body);
    const col = await findCollaborator(id);
    const { wid, uid } = req.session!;
    if (b.role && b.role !== col.platform_role) {
      await pool.query("update users set platform_role = $2 where id = $1", [id, b.role]);
      await audit(pool, wid, uid, "collaborator.role", col.email, { role: b.role });
    }
    if (b.active !== undefined && b.active === !!col.disabled_at) {
      await pool.query("update users set disabled_at = $2 where id = $1", [id, b.active ? null : new Date()]);
      await audit(pool, wid, uid, b.active ? "collaborator.enable" : "collaborator.disable", col.email);
    }
    return { ok: true };
  });

  // Nova senha provisória: só para quem ainda não criou a própria (nunca troca a senha de quem já usa a conta)
  app.post("/api/admin/collaborators/:id/temp-password", async (req, reply) => {
    await requireSuper(req);
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const col = await findCollaborator(id);
    if (!col.must_change_password) throw err(409, "PESSOA_JA_CRIOU_A_SENHA");
    const password = generateTempPassword();
    const u = await pool.query(
      `update users set password_hash = $2, password_changed_at = $4, temp_password_expires_at = now() + make_interval(days => $3)
       where id = $1 and must_change_password returning temp_password_expires_at`,
      [id, await hashPassword(password), TEMP_PASSWORD_TTL_DAYS, new Date()],
    );
    if (!u.rowCount) throw err(409, "PESSOA_JA_CRIOU_A_SENHA");
    await audit(pool, req.session!.wid, req.session!.uid, "collaborator.temp_password", col.email);
    return reply.header("cache-control", "no-store").send({ email: col.email, password, expiresAt: u.rows[0].temp_password_expires_at });
  });
}
