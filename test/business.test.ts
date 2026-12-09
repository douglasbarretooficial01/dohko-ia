import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CONFIG } from "../src/credits/config.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider, type LLMProvider, type StreamOptions } from "../src/llm/provider.js";
import type { MailMessage } from "../src/mail.js";
import { identityFromClaims, type SsoProviderConfig } from "../src/routes/sso.js";

// estes testes publicam apps sem tratar da cobrança: hospedagem grátis (a paga é testada em skills-downloads.test.ts)
CONFIG.hostingMonthlyBRL = 0;

const DB = process.env.TEST_DATABASE_URL;
const BASE = "https://ia.dohko.com.br";

describe("identidade do login corporativo", () => {
  it("Google: exige e-mail verificado; domínio só de conta Workspace (hd)", () => {
    expect(identityFromClaims("google", { sub: "1", email: "Ana@Acme.com.br", email_verified: true, hd: "acme.com.br", name: "Ana" })).toEqual({
      sub: "1",
      email: "ana@acme.com.br",
      name: "Ana",
      domain: "acme.com.br",
    });
    expect(identityFromClaims("google", { sub: "2", email: "x@gmail.com", email_verified: true }).domain).toBeNull();
    expect(() => identityFromClaims("google", { sub: "3", email: "a@acme.com.br", email_verified: false })).toThrow("EMAIL_NAO_VERIFICADO");
    // hd diferente do domínio do e-mail não comprova nada
    expect(identityFromClaims("google", { sub: "4", email: "a@outra.com", email_verified: true, hd: "acme.com.br" }).domain).toBeNull();
  });

  it("Microsoft: usa o UPN da conta corporativa e recusa conta pessoal", () => {
    expect(identityFromClaims("microsoft", { sub: "s", tid: "t1", preferred_username: "Eve@Contoso.com" })).toMatchObject({ email: "eve@contoso.com", domain: "contoso.com", sub: "t1:s" });
    expect(() => identityFromClaims("microsoft", { sub: "s", tid: "9188040d-6c67-4c5b-b112-36a304b66dad", preferred_username: "x@outlook.com" })).toThrow("CONTA_PESSOAL_MICROSOFT");
  });
});

describe.skipIf(!DB)("plano Business", () => {
  const pool = createPool(DB!);
  const engine = new CreditEngine(new PostgresRepo(pool));
  let lastOpts: StreamOptions | null = null;
  const mock = new MockProvider(0);
  const provider: LLMProvider = { name: "test", stream: (o, cb) => ((lastOpts = o), mock.stream(o, cb)) };
  const mails: MailMessage[] = [];

  // provedor OIDC falso (faz o papel de Google e Microsoft)
  let tokenServer: Server;
  let nextClaims: Record<string, any> = {};
  let lastTokenBody: URLSearchParams | null = null;
  const providers: SsoProviderConfig[] = [];

  let app: ReturnType<typeof buildApp>;
  const cookies: Record<string, string> = {};
  const keep = (who: string, r: any) => {
    const sc = ([] as string[]).concat(r.headers["set-cookie"] ?? []).find((c) => c.startsWith("dohko_session="));
    if (sc) cookies[who] = sc.split(";")[0];
    return r;
  };
  const as = (who: string) => ({
    call: async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown) =>
      keep(who, await app.inject({ method, url, headers: { cookie: cookies[who] ?? "", "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined })),
  });
  const signup = async (who: string, email: string, company?: string) =>
    (await as(who).call("POST", "/api/auth/signup", { name: who, email, password: "senha-forte-1", company })).json();

  /** Faz o login corporativo completo: start → (provedor) → callback. */
  const ssoLogin = async (who: string, provider: "google" | "microsoft", claims: Record<string, any>, opts: { invite?: string; tamper?: boolean } = {}) => {
    const start = await app.inject({ method: "GET", url: `/api/auth/sso/${provider}/start${opts.invite ? `?invite=${opts.invite}` : ""}` });
    expect(start.statusCode).toBe(302);
    const loc = new URL(String(start.headers.location));
    const state = loc.searchParams.get("state")!;
    const ssoCookie = String(start.headers["set-cookie"]).split(";")[0];
    nextClaims = claims;
    const r = await app.inject({
      method: "GET",
      url: `/api/auth/sso/${provider}/callback?code=abc&state=${opts.tamper ? "outro" : state}`,
      headers: { cookie: ssoCookie },
    });
    keep(who, r);
    return { status: r.statusCode, location: String(r.headers.location), authorize: loc };
  };
  const wsOf = async (who: string) => (await as(who).call("GET", "/api/me")).json().workspace;

  beforeAll(async () => {
    tokenServer = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        lastTokenBody = new URLSearchParams(body);
        const payload = Buffer.from(JSON.stringify(nextClaims)).toString("base64url");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: "x", id_token: `eyJhbGciOiJub25lIn0.${payload}.sig` }));
      });
    });
    await new Promise<void>((r) => tokenServer.listen(0, r));
    const tokenUrl = `http://127.0.0.1:${(tokenServer.address() as any).port}/token`;
    providers.push(
      { id: "google", label: "Google", clientId: "gid", clientSecret: "gsecret", authorizeUrl: "https://accounts.example/auth", tokenUrl, scope: "openid email profile" },
      { id: "microsoft", label: "Microsoft", clientId: "mid", clientSecret: "msecret", authorizeUrl: "https://login.example/auth", tokenUrl, scope: "openid email profile" },
    );
    app = buildApp({
      pool,
      engine,
      apiKey: "k".repeat(20),
      catalog: new ModelCatalog(),
      provider,
      sessionSecret: "s".repeat(40),
      appUrl: BASE,
      ssoProviders: providers,
      mailer: { name: "t", send: async (m) => void mails.push(m) },
    });
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    tokenServer.close();
  });

  // ---------- privacidade reforçada ----------

  let ownerWs = "";

  it("privacidade reforçada só no Business: o pedido ao modelo exige provedores sem retenção", async () => {
    ownerWs = (await signup("Dona", "dona@loja.com.br", "Loja")).workspace.id;
    const chat = (await as("Dona").call("POST", "/api/conversations", { kind: "chat" })).json().id;
    await as("Dona").call("POST", `/api/conversations/${chat}/messages`, { content: "oi" });
    expect(lastOpts!.privacy).toBe(false);

    await pool.query("update workspaces set plan_id = 'business_100' where id = $1", [ownerWs]);
    await engine.grantPlanCycle(ownerWs, "business_100", "inv_b1");
    const r = await as("Dona").call("POST", `/api/conversations/${chat}/messages`, { content: "oi de novo" });
    expect(lastOpts!.privacy).toBe(true);
    expect(r.payload).toContain('"privacy":true');
    expect((await as("Dona").call("GET", "/api/me")).json().workspace.isBusiness).toBe(true);
  });

  // ---------- limites por pessoa ----------

  it("limite mensal por pessoa: o dono define e o membro é barrado ao passar", async () => {
    const inv = (await as("Dona").call("POST", "/api/team/invites", {})).json();
    const beto = await (await as("Beto").call("POST", "/api/auth/signup", { name: "Beto", email: "beto@loja.com.br", password: "senha-forte-1", inviteToken: inv.token })).json();
    const chat = (await as("Beto").call("POST", "/api/conversations", { kind: "chat" })).json().id;

    expect((await as("Beto").call("PATCH", `/api/team/members/${beto.user.id}/limit`, { limit: 1 })).statusCode).toBe(403); // membro não define
    expect((await as("Dona").call("PATCH", `/api/team/members/${beto.user.id}/limit`, { limit: 0 })).statusCode).toBe(200);

    const blocked = await as("Beto").call("POST", `/api/conversations/${chat}/messages`, { content: "me ajuda com um texto" });
    expect(blocked.statusCode).toBe(402);
    expect(blocked.json()).toMatchObject({ error: "LIMITE_DO_MEMBRO", limit: 0 });

    await as("Dona").call("PATCH", `/api/team/members/${beto.user.id}/limit`, { limit: null });
    const ok = await as("Beto").call("POST", `/api/conversations/${chat}/messages`, { content: "me ajuda com um texto" });
    expect(ok.statusCode).toBe(200);

    const team = (await as("Dona").call("GET", "/api/team")).json();
    expect(team.business).toBe(true);
    expect(team.members.find((m: any) => m.email === "beto@loja.com.br").used_this_month).toBeGreaterThan(0);
  });

  it("limites não existem fora do Business", async () => {
    const x = await signup("Xis", "xis@outra.com");
    expect((await as("Xis").call("PATCH", `/api/team/members/${x.user.id}/limit`, { limit: 10 })).statusCode).toBe(403);
  });

  // ---------- auditoria ----------

  it("auditoria: registra as ações da equipe; só o dono do Business vê", async () => {
    const appConv = (await as("Dona").call("POST", "/api/conversations", { kind: "build" })).json().id;
    await as("Dona").call("POST", `/api/conversations/${appConv}/messages`, { content: "Agenda da loja" });
    await as("Dona").call("POST", `/api/conversations/${appConv}/publish`);
    await as("Dona").call("POST", "/api/experts", { name: "Atendimento", instructions: "Responda clientes com educação." });

    expect((await as("Beto").call("GET", "/api/audit")).statusCode).toBe(403);
    expect((await as("Xis").call("GET", "/api/audit")).statusCode).toBe(403); // dono, mas sem Business

    const log = (await as("Dona").call("GET", "/api/audit")).json();
    const actions = log.map((e: any) => e.action);
    for (const a of ["invite.create", "member.join", "member.limit", "app.publish", "expert.create"]) expect(actions).toContain(a);
    expect(log[0].action).toBe("expert.create"); // mais recente primeiro
    expect(log.find((e: any) => e.action === "member.limit").actor_name).toBe("Dona");
  });

  // ---------- login corporativo ----------

  it("lista os provedores configurados e manda ao provedor com PKCE e estado", async () => {
    expect((await app.inject({ method: "GET", url: "/api/auth/sso/providers" })).json()).toEqual([
      { id: "google", label: "Google" },
      { id: "microsoft", label: "Microsoft" },
    ]);
    const r = await ssoLogin("Ana", "google", { sub: "g-ana", email: "ana@acme.com.br", email_verified: true, hd: "acme.com.br", name: "Ana Acme" });
    expect(r.authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(r.authorize.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/sso/google/callback`);
    expect(lastTokenBody!.get("client_secret")).toBe("gsecret");
    expect(lastTokenBody!.get("code_verifier")).toBeTruthy();
    expect(r.location).toBe(`${BASE}/`);
    const ws = await wsOf("Ana");
    expect(ws.name).toBe("acme.com.br"); // conta nova ganha workspace próprio
  });

  it("estado adulterado ou e-mail não verificado são recusados", async () => {
    expect((await ssoLogin("Z", "google", { sub: "g-z", email: "z@acme.com.br", email_verified: true, hd: "acme.com.br" }, { tamper: true })).location).toContain("sso_erro=SESSAO_DE_LOGIN_EXPIRADA");
    expect((await ssoLogin("Z", "google", { sub: "g-z", email: "z@acme.com.br", email_verified: false })).location).toContain("sso_erro=EMAIL_NAO_VERIFICADO");
    expect((await ssoLogin("Z", "microsoft", { sub: "m", tid: "9188040d-6c67-4c5b-b112-36a304b66dad", preferred_username: "z@outlook.com" })).location).toContain(
      "sso_erro=CONTA_PESSOAL_MICROSOFT",
    );
    expect((await pool.query("select 1 from users where email = 'z@acme.com.br'")).rowCount).toBe(0);
  });

  it("dono do Business reivindica o domínio que comprovou; quem não comprovou não consegue", async () => {
    // Gil entra antes da configuração e ganha workspace próprio
    await ssoLogin("Gil", "google", { sub: "g-gil", email: "gil@acme.com.br", email_verified: true, hd: "acme.com.br", name: "Gil" });
    const anaWs = (await wsOf("Ana")).id;
    await pool.query("update workspaces set plan_id = 'business_100' where id = $1", [anaWs]);

    // conta com senha (domínio não comprovado) não reivindica nada
    await pool.query("update workspaces set plan_id = 'business_100' where id = $1", [(await wsOf("Xis")).id]);
    expect((await as("Xis").call("PUT", "/api/sso/settings", { autoJoin: true, required: false })).json().error).toBe("ENTRE_PELO_LOGIN_CORPORATIVO_PRIMEIRO");

    const set = await as("Ana").call("PUT", "/api/sso/settings", { autoJoin: true, required: false });
    expect(set.json()).toMatchObject({ domain: "acme.com.br", provider: "google" });

    // Gil tem o mesmo domínio comprovado, mas ele já pertence ao workspace da Ana
    await pool.query("update workspaces set plan_id = 'business_100' where id = $1", [(await wsOf("Gil")).id]);
    expect((await as("Gil").call("PUT", "/api/sso/settings", { autoJoin: true, required: false })).statusCode).toBe(409);
  });

  it("quem entra com e-mail do domínio cai direto na equipe; convite também funciona pelo login corporativo", async () => {
    await ssoLogin("Bruno", "google", { sub: "g-bruno", email: "bruno@acme.com.br", email_verified: true, hd: "acme.com.br", name: "Bruno" });
    const anaWs = (await wsOf("Ana")).id;
    expect((await wsOf("Bruno")).id).toBe(anaWs);
    const log = (await as("Ana").call("GET", "/api/audit")).json();
    expect(log.some((e: any) => e.action === "member.join" && e.target === "bruno@acme.com.br")).toBe(true);

    const inv = (await as("Ana").call("POST", "/api/team/invites", {})).json();
    await ssoLogin("Eve", "microsoft", { sub: "m-eve", tid: "contoso-tid", preferred_username: "eve@contoso.com", name: "Eve" }, { invite: inv.token });
    expect((await wsOf("Eve")).id).toBe(anaWs);
  });

  it("login corporativo obrigatório: e-mails do domínio não entram nem se cadastram com senha", async () => {
    await signup("Dani", "dani@acme.com.br"); // criada antes da regra
    await as("Ana").call("PUT", "/api/sso/settings", { autoJoin: true, required: true });

    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "dani@acme.com.br", password: "senha-forte-1" } });
    expect(login.statusCode).toBe(403);
    expect(login.json().error).toBe("USE_O_LOGIN_CORPORATIVO");
    const sign = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { name: "Carla", email: "carla@acme.com.br", password: "senha-forte-1" } });
    expect(sign.json().error).toBe("USE_O_LOGIN_CORPORATIVO");

    const before = mails.length;
    await app.inject({ method: "POST", url: "/api/auth/forgot", payload: { email: "dani@acme.com.br" } });
    expect(mails.length).toBe(before); // não manda link de senha

    // outros domínios seguem normais; e a Dani entra pelo login corporativo
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "dona@loja.com.br", password: "senha-forte-1" } })).statusCode).toBe(200);
    const r = await ssoLogin("Dani", "google", { sub: "g-dani", email: "dani@acme.com.br", email_verified: true, hd: "acme.com.br", name: "Dani" });
    expect(r.location).toBe(`${BASE}/`);
  });

  it("configuração do login corporativo é só do dono do Business, e fica na auditoria", async () => {
    expect((await as("Bruno").call("GET", "/api/sso/settings")).statusCode).toBe(403);
    const s = (await as("Ana").call("GET", "/api/sso/settings")).json();
    expect(s).toMatchObject({ verifiedDomain: "acme.com.br", config: { domain: "acme.com.br", required: true, autoJoin: true } });
    const log = (await as("Ana").call("GET", "/api/audit")).json();
    expect(log.filter((e: any) => e.action === "sso.configure")).toHaveLength(2);
  });
});
