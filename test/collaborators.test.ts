import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider } from "../src/llm/provider.js";
import { adminLevelOf } from "../src/routes/collaborators.js";

describe("nível de administração", () => {
  const supers = new Set(["douglas@dohko.com"]);
  it("superadmin vem do servidor; admin só se ativo; resto é comum", () => {
    expect(adminLevelOf(supers, { email: "Douglas@Dohko.com" })).toBe("super");
    expect(adminLevelOf(supers, { email: "a@x.com", platform_role: "admin" })).toBe("admin");
    expect(adminLevelOf(supers, { email: "a@x.com", platform_role: "admin", disabled_at: new Date() })).toBeNull();
    expect(adminLevelOf(supers, { email: "a@x.com", platform_role: "collaborator" })).toBeNull();
    expect(adminLevelOf(supers, { email: "a@x.com" })).toBeNull();
  });
});

const DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!DB)("colaboradores cadastrados pelo superadmin", () => {
  const pool = createPool(DB!);
  const app = buildApp({
    pool,
    engine: new CreditEngine(new PostgresRepo(pool)),
    apiKey: "k".repeat(20),
    catalog: new ModelCatalog(),
    provider: new MockProvider(0),
    sessionSecret: "s".repeat(40),
    adminEmails: ["douglas@dohko.com"],
  });
  const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers["set-cookie"]).split(";")[0];
  const call = (cookie: string | undefined, method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    app.inject({ method, url, headers: { cookie: cookie ?? "", "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });
  const login = (email: string, password: string) => app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });

  let sup = "";
  let wid = "";
  const ana = { id: "", password: "", cookie: "" };

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    const r = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Douglas", email: "douglas@dohko.com", password: "senha-forte-1", company: "Dohko" } });
    sup = cookieOf(r);
    wid = r.json().workspace.id;
    await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Cliente Comum", email: "cliente@x.com", password: "senha-do-cliente" } });
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it("me diz quem é superadmin", async () => {
    const me = (await call(sup, "GET", "/api/me")).json();
    expect(me.isAdmin).toBe(true);
    expect(me.isSuperAdmin).toBe(true);
  });

  it("superadmin cria acesso com senha provisória; conta entra no workspace dele", async () => {
    const r = await call(sup, "POST", "/api/admin/collaborators", { name: "Ana Lima", email: "Ana@Dohko.com", role: "admin" });
    expect(r.statusCode).toBe(201);
    expect(r.headers["cache-control"]).toBe("no-store");
    const b = r.json();
    expect(b).toMatchObject({ email: "ana@dohko.com", role: "admin", status: "criado" });
    expect(b.password).toMatch(/^.{4}-.{4}-.{4}$/);
    Object.assign(ana, { id: b.id, password: b.password });

    const row = (await pool.query("select password_hash, must_change_password, platform_role from users where id = $1", [b.id])).rows[0];
    expect(row.password_hash).not.toContain(b.password);
    expect(row).toMatchObject({ must_change_password: true, platform_role: "admin" });
    expect((await pool.query("select 1 from memberships where user_id = $1 and workspace_id = $2", [b.id, wid])).rowCount).toBe(1);
    const aud = (await pool.query("select meta::text from audit_log where action = 'collaborator.create'")).rows[0].meta;
    expect(aud).not.toContain(b.password);

    const list = (await call(sup, "GET", "/api/admin/collaborators")).json().collaborators;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ email: "ana@dohko.com", role: "admin", pending: true, disabled_at: null });
  });

  it("primeiro acesso troca a senha; depois o admin vê o painel, mas não gerencia colaboradores", async () => {
    const first = cookieOf(await login("ana@dohko.com", ana.password));
    const ok = await call(first, "POST", "/api/account/password", { currentPassword: ana.password, newPassword: "senha-da-ana-1" });
    expect(ok.statusCode).toBe(200);
    ana.cookie = cookieOf(ok);
    const me = (await call(ana.cookie, "GET", "/api/me")).json();
    expect(me).toMatchObject({ isAdmin: true, isSuperAdmin: false });
    expect(me.workspace.id).toBe(wid);
    expect((await call(ana.cookie, "GET", "/api/admin/status")).statusCode).toBe(200);
    expect((await call(ana.cookie, "GET", "/api/admin/collaborators")).json().error).toBe("SOMENTE_SUPERADMIN");
    expect((await call(ana.cookie, "POST", "/api/admin/collaborators", { name: "Outro", email: "o@x.com" })).statusCode).toBe(403);
    // e não dá mais para gerar senha provisória para ela
    expect((await call(sup, "POST", `/api/admin/collaborators/${ana.id}/temp-password`)).json().error).toBe("PESSOA_JA_CRIOU_A_SENHA");
  });

  it("trocar para colaborador tira o painel na hora", async () => {
    expect((await call(sup, "PATCH", `/api/admin/collaborators/${ana.id}`, { role: "collaborator" })).statusCode).toBe(200);
    expect((await call(ana.cookie, "GET", "/api/admin/stats")).statusCode).toBe(403);
    expect((await call(ana.cookie, "GET", "/api/me")).json().isAdmin).toBe(false);
    expect((await call(ana.cookie, "GET", "/api/conversations")).statusCode).toBe(200); // continua usando a Dohko
  });

  it("desativar derruba a sessão e bloqueia login e redefinição; reativar devolve o acesso", async () => {
    expect((await call(sup, "PATCH", `/api/admin/collaborators/${ana.id}`, { active: false })).statusCode).toBe(200);
    const s = await call(ana.cookie, "GET", "/api/me");
    expect(s.statusCode).toBe(401);
    expect(s.json().error).toBe("ACESSO_DESATIVADO");
    expect((await login("ana@dohko.com", "senha-errada")).json().error).toBe("EMAIL_OU_SENHA_INVALIDOS"); // não revela a conta
    expect((await login("ana@dohko.com", "senha-da-ana-1")).json().error).toBe("ACESSO_DESATIVADO");
    await app.inject({ method: "POST", url: "/api/auth/forgot", payload: { email: "ana@dohko.com" } });
    expect((await pool.query("select count(*)::int as n from password_resets where user_id = $1", [ana.id])).rows[0].n).toBe(0);
    expect((await call(sup, "GET", "/api/admin/collaborators")).json().collaborators[0].disabled_at).toBeTruthy();

    expect((await call(sup, "PATCH", `/api/admin/collaborators/${ana.id}`, { active: true })).statusCode).toBe(200);
    expect((await login("ana@dohko.com", "senha-da-ana-1")).statusCode).toBe(200);
  });

  it("conta existente só ganha o papel (senha intocada); superadmin e contas comuns não são alteráveis", async () => {
    const before = (await pool.query("select password_hash from users where email = 'cliente@x.com'")).rows[0].password_hash;
    const r = await call(sup, "POST", "/api/admin/collaborators", { name: "Cliente Comum", email: "cliente@x.com" });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ status: "adicionado", role: "collaborator" });
    expect(r.json().password).toBeUndefined();
    expect((await pool.query("select password_hash from users where email = 'cliente@x.com'")).rows[0].password_hash).toBe(before);
    expect((await login("cliente@x.com", "senha-do-cliente")).statusCode).toBe(200);

    expect((await call(sup, "POST", "/api/admin/collaborators", { name: "Eu", email: "douglas@dohko.com" })).json().error).toBe("NAO_PODE_ALTERAR_SUPERADMIN");
    const supId = (await call(sup, "GET", "/api/me")).json().user.id;
    expect((await call(sup, "PATCH", `/api/admin/collaborators/${supId}`, { active: false })).statusCode).toBe(404);
    expect((await call(sup, "POST", "/api/admin/collaborators", { name: "X", email: "nao-e-email" })).statusCode).toBe(400);
  });

  it("nova senha provisória para quem ainda não entrou invalida a anterior", async () => {
    const b = (await call(sup, "POST", "/api/admin/collaborators", { name: "Rui Novo", email: "rui@dohko.com" })).json();
    const r = await call(sup, "POST", `/api/admin/collaborators/${b.id}/temp-password`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect((await login("rui@dohko.com", b.password)).statusCode).toBe(401);
    expect((await login("rui@dohko.com", r.json().password)).statusCode).toBe(200);
  });
});
