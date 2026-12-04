import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { generateTempPassword, TEMP_PASSWORD_ALPHABET } from "../src/auth.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider } from "../src/llm/provider.js";

describe("senha provisória", () => {
  it("formato legível (xxxx-xxxx-xxxx), sem caracteres que se confundem, sempre com minúscula, maiúscula e número", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const p = generateTempPassword();
      expect(p).toMatch(/^[a-zA-Z2-9]{4}-[a-zA-Z2-9]{4}-[a-zA-Z2-9]{4}$/);
      expect(p).not.toMatch(/[01OIl]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[2-9]/);
      seen.add(p);
    }
    expect(seen.size).toBe(500);
    expect(12 * Math.log2(TEMP_PASSWORD_ALPHABET.length)).toBeGreaterThan(65); // ~68 bits
  });
});

const DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!DB)("convite com senha provisória", () => {
  const pool = createPool(DB!);
  const app = buildApp({
    pool,
    engine: new CreditEngine(new PostgresRepo(pool)),
    apiKey: "k".repeat(20),
    catalog: new ModelCatalog(),
    provider: new MockProvider(0),
    sessionSecret: "s".repeat(40),
  });
  const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers["set-cookie"]).split(";")[0];
  const call = (cookie: string | undefined, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) =>
    app.inject({ method, url, headers: { cookie: cookie ?? "", "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });
  const login = (email: string, password: string) => app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });

  let owner = "";
  let maria = { password: "", cookie: "", id: "" };

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    owner = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Douglas", email: "dono@dohko.com", password: "senha-forte-1", company: "Dohko" } }));
    await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Bia Antiga", email: "bia@x.com", password: "senha-da-bia-1" } });
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it("dono cadastra uma lista: cria contas novas com senha, adiciona quem já tem conta, aponta repetidos", async () => {
    const r = await call(owner, "POST", "/api/team/people", {
      people: [
        { name: "Maria Souza", email: "Maria@Empresa.com.br" },
        { name: "Bia Antiga", email: "bia@x.com" },
        { name: "Maria de novo", email: "maria@empresa.com.br" },
      ],
    });
    expect(r.statusCode).toBe(201);
    expect(r.headers["cache-control"]).toBe("no-store");
    const [m, b, rep] = r.json().results;
    expect(m).toMatchObject({ email: "maria@empresa.com.br", status: "criado" });
    expect(m.password).toMatch(/^.{4}-.{4}-.{4}$/);
    expect(new Date(m.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 86400_000);
    expect(b).toMatchObject({ status: "adicionado" });
    expect(b.password).toBeUndefined(); // nunca troca a senha de quem já tem conta
    expect(rep.status).toBe("repetido");
    maria.password = m.password;

    // no banco não fica a senha, só o hash
    const row = (await pool.query("select password_hash, must_change_password from users where email = 'maria@empresa.com.br'")).rows[0];
    expect(row.password_hash).not.toContain(m.password);
    expect(row.must_change_password).toBe(true);
    // e a auditoria não guarda a senha
    const aud = (await pool.query("select meta::text from audit_log where action = 'member.create'")).rows[0].meta;
    expect(aud).not.toContain(m.password);

    // Bia continua entrando com a senha dela
    expect((await login("bia@x.com", "senha-da-bia-1")).statusCode).toBe(200);
  });

  it("membro comum não cadastra; lista inválida é recusada", async () => {
    const bia = cookieOf(await login("bia@x.com", "senha-da-bia-1"));
    // bia entra no workspace dela (o primeiro); troca para o do Douglas
    const wid = (await call(owner, "GET", "/api/me")).json().workspace.id;
    const sw = await call(bia, "POST", "/api/workspaces/switch", { workspaceId: wid });
    const biaHere = cookieOf(sw);
    expect((await call(biaHere, "POST", "/api/team/people", { people: [{ name: "X Y", email: "x@y.com" }] })).statusCode).toBe(403);
    expect((await call(owner, "POST", "/api/team/people", { people: [{ name: "X", email: "nao-e-email" }] })).statusCode).toBe(400);
  });

  it("primeiro acesso: entra com a provisória, mas só pode trocar a senha", async () => {
    const r = await login("maria@empresa.com.br", maria.password);
    expect(r.statusCode).toBe(200);
    expect(r.json().mustChangePassword).toBe(true);
    maria.cookie = cookieOf(r);
    maria.id = r.json().user.id;

    expect((await call(maria.cookie, "GET", "/api/me")).statusCode).toBe(200);
    for (const [method, url] of [["GET", "/api/conversations"], ["GET", "/api/models"], ["POST", "/api/conversations"], ["GET", "/api/team"]] as const) {
      const x = await call(maria.cookie, method, url, method === "POST" ? { kind: "chat" } : undefined);
      expect(x.statusCode, url).toBe(403);
      expect(x.json().error).toBe("TROQUE_A_SENHA");
    }
  });

  it("dono vê 'aguardando 1º acesso' e pode gerar outra senha provisória (a antiga para de valer)", async () => {
    const team = (await call(owner, "GET", "/api/team")).json();
    const m = team.members.find((x: { email: string }) => x.email === "maria@empresa.com.br");
    expect(m.pending).toBe(true);
    expect(m.temp_expires_at).toBeTruthy();

    const r = await call(owner, "POST", `/api/team/members/${maria.id}/temp-password`);
    expect(r.statusCode).toBe(200);
    const fresh = r.json().password;
    expect(fresh).not.toBe(maria.password);
    expect((await login("maria@empresa.com.br", maria.password)).statusCode).toBe(401);
    // a sessão aberta com a senha antiga também cai
    expect((await call(maria.cookie, "GET", "/api/me")).statusCode).toBe(401);
    maria.password = fresh;
    maria.cookie = cookieOf(await login("maria@empresa.com.br", fresh));
  });

  it("troca de senha: confere a provisória, recusa igual, libera o uso e derruba sessões antigas", async () => {
    const old = maria.cookie;
    expect((await call(old, "POST", "/api/account/password", { currentPassword: "errada-123", newPassword: "minha-senha-nova" })).json().error).toBe("SENHA_ATUAL_INCORRETA");
    expect((await call(old, "POST", "/api/account/password", { currentPassword: maria.password, newPassword: maria.password })).json().error).toBe("SENHA_IGUAL_A_ATUAL");
    expect((await call(old, "POST", "/api/account/password", { currentPassword: maria.password, newPassword: "curta" })).statusCode).toBe(400);

    const ok = await call(old, "POST", "/api/account/password", { currentPassword: maria.password, newPassword: "minha-senha-nova" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().mustChangePassword).toBe(false);
    const fresh = cookieOf(ok);
    expect((await call(fresh, "GET", "/api/conversations")).statusCode).toBe(200);
    expect((await call(old, "GET", "/api/me")).statusCode).toBe(401);
    expect((await login("maria@empresa.com.br", maria.password)).statusCode).toBe(401);
    expect((await login("maria@empresa.com.br", "minha-senha-nova")).statusCode).toBe(200);
  });

  it("depois que a pessoa criou a senha, o dono não consegue mais gerar senha para ela", async () => {
    const r = await call(owner, "POST", `/api/team/members/${maria.id}/temp-password`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("PESSOA_JA_CRIOU_A_SENHA");
    const bia = (await pool.query("select id from users where email = 'bia@x.com'")).rows[0].id;
    expect((await call(owner, "POST", `/api/team/members/${bia}/temp-password`)).json().error).toBe("PESSOA_JA_CRIOU_A_SENHA");
  });

  it("senha provisória vencida não entra", async () => {
    const r = (await call(owner, "POST", "/api/team/people", { people: [{ name: "Caio Lento", email: "caio@empresa.com.br" }] })).json().results[0];
    await pool.query("update users set temp_password_expires_at = now() - interval '1 minute' where email = 'caio@empresa.com.br'");
    const x = await login("caio@empresa.com.br", r.password);
    expect(x.statusCode).toBe(401);
    expect(x.json().error).toBe("SENHA_PROVISORIA_EXPIRADA");
  });

  it("limite diário de cadastros por equipe", async () => {
    const wid = (await call(owner, "GET", "/api/me")).json().workspace.id;
    await pool.query(
      "insert into audit_log (workspace_id, action) select $1, 'member.create' from generate_series(1, 199)",
      [wid],
    );
    const r = await call(owner, "POST", "/api/team/people", { people: [{ name: "Um A", email: "a1@e.com" }, { name: "Dois B", email: "a2@e.com" }] });
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toBe("LIMITE_DIARIO_DE_CADASTROS");
  });
});
