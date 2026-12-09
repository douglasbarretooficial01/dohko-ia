import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CONFIG } from "../src/credits/config.js";
import { CreditEngine, InMemoryRepo, InsufficientCreditsError } from "../src/credits/index.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { MockProvider, type LLMProvider, type StreamOptions } from "../src/llm/provider.js";
import { BUILTIN_SKILLS, skillsSystemNote } from "../src/routes/skills.js";
import { handleStripeEvent } from "../src/billing/stripe.js";

describe("cobrança fixa (download)", () => {
  const WS = "ws_dl";
  const mk = () => {
    const repo = new InMemoryRepo();
    return { repo, engine: new CreditEngine(repo, () => new Date("2026-12-09T12:00:00Z")) };
  };

  it("não usa créditos grátis do dia e avisa o saldo pago", async () => {
    const { engine } = mk();
    await engine.grantDaily(WS);
    const e = await engine.chargeFixed(WS, "dl_1", 5).catch((x) => x);
    expect(e).toBeInstanceOf(InsufficientCreditsError);
    expect(e.available).toBe(0);
    expect((await engine.balance(WS)).daily.build).toBe(CONFIG.dailyBuildCredits);
  });

  it("debita dos créditos pagos uma vez só por ação", async () => {
    const { engine, repo } = mk();
    await engine.grantDaily(WS);
    await engine.grantTopup(WS, 12, "pay_1");
    expect(await engine.chargeFixed(WS, "dl_1", 5)).toEqual({ charged: 5, duplicate: false });
    expect(await engine.chargeFixed(WS, "dl_1", 5)).toEqual({ charged: 0, duplicate: true });
    const b = await engine.balance(WS);
    expect(b.general).toBe(7);
    expect(b.daily.build).toBe(CONFIG.dailyBuildCredits);
    expect(repo.ledger.filter((l) => l.type === "debit" && l.actionId === "dl_1").reduce((s, l) => s + l.amount, 0)).toBe(-5);
  });
});

describe("habilidades no prompt", () => {
  it("monta o bloco com as instruções e ignora lista vazia", () => {
    expect(skillsSystemNote([])).toBe("");
    const note = skillsSystemNote([BUILTIN_SKILLS[0]]);
    expect(note).toContain(`<habilidade nome="${BUILTIN_SKILLS[0].name}">`);
    expect(note).toContain(BUILTIN_SKILLS[0].instructions);
    expect(note).toContain("as regras acima valem");
  });
});

const DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!DB)("habilidades, apps no ar e download pago (/api)", () => {
  const pool = createPool(DB!);
  const engine = new CreditEngine(new PostgresRepo(pool));
  const mock = new MockProvider(0);
  let lastSystem = "";
  const provider: LLMProvider = {
    name: "test",
    async stream(opts: StreamOptions, onDelta) {
      const sys = opts.messages.find((m) => m.role === "system");
      lastSystem = typeof sys?.content === "string" ? sys.content : "";
      return mock.stream(opts, onDelta);
    },
  };
  // Stripe falso: guarda os checkouts e as atualizações de assinatura
  const stripeCalls = { checkout: [] as any[], update: [] as any[] };
  let hostingMeta: Record<string, string> = {};
  const fakeStripe: any = {
    customers: { create: async () => ({ id: "cus_1" }) },
    checkout: { sessions: { create: async (p: any) => (stripeCalls.checkout.push(p), { url: "https://checkout.stripe.com/h" }) } },
    subscriptions: {
      retrieve: async (id: string) => ({ id, metadata: hostingMeta }),
      update: async (id: string, p: any) => (stripeCalls.update.push({ id, ...p }), { id }),
    },
  };
  // GitHub falso: responde conforme `gh.next`
  const gh = { calls: [] as { url: string; init?: RequestInit }[], getStatus: 404, getSha: "", putStatus: 201 };
  const githubFetch = (async (url: string, init?: RequestInit) => {
    gh.calls.push({ url: String(url), init });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (!init?.method || init.method === "GET") return gh.getStatus === 200 ? json(200, { sha: gh.getSha }) : json(gh.getStatus, { message: "x" });
    return gh.putStatus < 300 ? json(gh.putStatus, { commit: { html_url: "https://github.com/ana/loja/commit/abc123" } }) : json(gh.putStatus, { message: "x" });
  }) as unknown as typeof fetch;
  const app = buildApp({ pool, engine, apiKey: "k".repeat(20), catalog: new ModelCatalog(), provider, sessionSecret: "s".repeat(40), stripe: fakeStripe, appUrl: "http://localhost:3000", githubFetch });
  const billingDeps = () => ({ stripe: fakeStripe, pool, engine, prices: {}, appUrl: "http://localhost:3000" });
  let cookie = "";
  let other = "";
  let wid = "";
  const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown, c = cookie) =>
    app.inject({ method, url, headers: { cookie: c, "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });
  const signup = async (name: string, email: string) => {
    const r = await call("POST", "/api/auth/signup", { name, email, password: "senha-forte-1", company: `${name} Ltda` }, "");
    return { cookie: String(r.headers["set-cookie"]).split(";")[0], wid: r.json().workspace.id as string };
  };
  const newConv = async (kind: "chat" | "build") => (await call("POST", "/api/conversations", { kind })).json().id as string;

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    ({ cookie, wid } = await signup("Ana", "ana@loja.com"));
    ({ cookie: other } = await signup("Beto", "beto@outra.com"));
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  // ---------- habilidades ----------

  it("lista as habilidades prontas e cria uma da empresa", async () => {
    const list = (await call("GET", "/api/skills")).json();
    expect(list.builtin.map((s: any) => s.id)).toContain("dohko:whatsapp");
    expect(list.custom).toEqual([]);
    expect(list.maxActive).toBe(5);

    const r = await call("POST", "/api/skills", { name: "Tom da Loja", instructions: "Sempre chame o cliente de 'querido cliente' e assine como Loja da Ana.", appliesTo: "chat" });
    expect(r.statusCode).toBe(201);
    const custom = (await call("GET", "/api/skills")).json().custom;
    expect(custom).toHaveLength(1);
    expect(custom[0]).toEqual(expect.objectContaining({ name: "Tom da Loja", appliesTo: "chat", canEdit: true, builtin: false }));
    // outro workspace não vê
    expect((await call("GET", "/api/skills", undefined, other)).json().custom).toEqual([]);
  });

  it("habilidades ligadas entram no prompt da conversa", async () => {
    const custom = (await call("GET", "/api/skills")).json().custom[0];
    const id = await newConv("chat");
    const put = await call("PUT", `/api/conversations/${id}/skills`, { skillIds: ["dohko:whatsapp", custom.id] });
    expect(put.statusCode).toBe(200);
    expect((await call("GET", `/api/conversations/${id}`)).json().skillIds).toEqual(["dohko:whatsapp", custom.id]);

    const msg = await call("POST", `/api/conversations/${id}/messages`, { content: "Escreva uma mensagem de boas-vindas" });
    expect(msg.statusCode).toBe(200);
    expect(lastSystem).toContain('<habilidade nome="Texto para WhatsApp">');
    expect(lastSystem).toContain("querido cliente");

    // desligar tudo tira do prompt
    await call("PUT", `/api/conversations/${id}/skills`, { skillIds: [] });
    await call("POST", `/api/conversations/${id}/messages`, { content: "Outra pergunta" });
    expect(lastSystem).not.toContain("<habilidade");
  });

  it("recusa habilidade de outro tipo, desconhecida, de outro workspace ou acima do limite", async () => {
    const chat = await newConv("chat");
    expect((await call("PUT", `/api/conversations/${chat}/skills`, { skillIds: ["dohko:acessibilidade"] })).json().error).toBe("HABILIDADE_INVALIDA");
    expect((await call("PUT", `/api/conversations/${chat}/skills`, { skillIds: ["dohko:inexistente"] })).statusCode).toBe(400);
    const theirs = (await call("POST", "/api/skills", { name: "Do Beto", instructions: "Instrução secreta do workspace do Beto." }, other)).json();
    expect((await call("PUT", `/api/conversations/${chat}/skills`, { skillIds: [theirs.id] })).json().error).toBe("HABILIDADE_INVALIDA");
    const six = BUILTIN_SKILLS.map((s) => s.id).concat("x");
    expect((await call("PUT", `/api/conversations/${chat}/skills`, { skillIds: six })).statusCode).toBe(400);
    // conversa de outra pessoa
    expect((await call("PUT", `/api/conversations/${chat}/skills`, { skillIds: [] }, other)).statusCode).toBe(404);
  });

  it("habilidade de construtor entra no prompt do construtor", async () => {
    const id = await newConv("build");
    expect((await call("PUT", `/api/conversations/${id}/skills`, { skillIds: ["dohko:celular-primeiro"] })).statusCode).toBe(200);
    await call("POST", `/api/conversations/${id}/messages`, { content: "Um app de agenda" });
    expect(lastSystem).toContain('<habilidade nome="App pensado para celular">');
  });

  it("pronta não edita; apagar a da empresa desliga das conversas", async () => {
    expect((await call("PATCH", "/api/skills/dohko:whatsapp", { name: "X", instructions: "mudando a pronta" })).statusCode).toBe(403);
    const custom = (await call("GET", "/api/skills")).json().custom[0];
    const id = await newConv("chat");
    await call("PUT", `/api/conversations/${id}/skills`, { skillIds: [custom.id, "dohko:resumo-executivo"] });
    const upd = await call("PATCH", `/api/skills/${custom.id}`, { name: "Tom novo", instructions: "Instruções atualizadas da loja.", appliesTo: "both" });
    expect(upd.statusCode).toBe(200);
    expect((await call("DELETE", `/api/skills/${custom.id}`)).statusCode).toBe(200);
    expect((await call("GET", `/api/conversations/${id}`)).json().skillIds).toEqual(["dohko:resumo-executivo"]);
    const log = await pool.query("select action from audit_log where action like 'skill.%' and workspace_id = $1 order by created_at", [wid]);
    expect(log.rows.map((r) => r.action)).toEqual(["skill.create", "skill.update", "skill.delete"]);
  });

  // ---------- apps no ar e download ----------

  let appId = "";
  let slug = "";
  it("publicar exige hospedagem paga (R$ por mês)", async () => {
    appId = await newConv("build");
    expect((await call("POST", `/api/conversations/${appId}/template`, { template: "cardapio" })).statusCode).toBe(200);
    expect((await call("GET", `/api/conversations/${appId}`)).json().hosting).toEqual({ priceBRL: CONFIG.hostingMonthlyBRL, active: false, until: null, renews: false, trial: false });
    const pub = await call("POST", `/api/conversations/${appId}/publish`);
    expect(pub.statusCode).toBe(402);
    expect(pub.json().error).toBe("HOSPEDAGEM_NECESSARIA");
    expect((await call("GET", "/api/apps")).json()).toEqual({ hostingPriceBRL: CONFIG.hostingMonthlyBRL, apps: [] });
  });

  it("checkout da hospedagem é uma assinatura mensal do app", async () => {
    const r = await call("POST", `/api/conversations/${appId}/hosting/checkout`);
    expect(r.json().url).toContain("checkout.stripe.com");
    const p = stripeCalls.checkout.at(-1);
    expect(p.mode).toBe("subscription");
    expect(p.line_items[0].price_data).toEqual(expect.objectContaining({ currency: "brl", unit_amount: Math.round(CONFIG.hostingMonthlyBRL * 100), recurring: { interval: "month" } }));
    expect(p.subscription_data.metadata).toEqual({ kind: "hosting", workspace_id: wid, conversation_id: appId });
    // conversa de outra pessoa
    expect((await call("POST", `/api/conversations/${appId}/hosting/checkout`, undefined, other)).statusCode).toBe(404);
  });

  it("pagamento confirmado publica o app e ele aparece em Apps no ar", async () => {
    hostingMeta = { kind: "hosting", workspace_id: wid, conversation_id: appId };
    const end = Math.floor(Date.now() / 1000) + 30 * 86400;
    const invoice = { id: "in_h1", parent: { subscription_details: { subscription: "sub_h1" } }, lines: { data: [{ period: { end } }] } };
    const res = await handleStripeEvent(billingDeps() as any, { type: "invoice.paid", data: { object: invoice } } as any);
    expect(res).toEqual({ hosting: appId });
    // repetir o evento não muda nada
    await handleStripeEvent(billingDeps() as any, { type: "invoice.paid", data: { object: invoice } } as any);

    const conv = (await call("GET", `/api/conversations/${appId}`)).json();
    expect(conv.published).not.toBeNull();
    expect(conv.hosting).toEqual(expect.objectContaining({ active: true, renews: true }));
    slug = conv.published.slug;
    expect((await app.inject({ method: "GET", url: `/p/${slug}` })).statusCode).toBe(200);
    const list = (await call("GET", "/api/apps")).json();
    expect(list.apps).toHaveLength(1);
    expect(list.apps[0]).toEqual(expect.objectContaining({ id: appId, slug, url: `/p/${slug}`, publishedVersion: 1, currentVersion: 1, records: 0, hostingActive: true, hostingRenews: true }));
    expect((await call("GET", "/api/apps", undefined, other)).json().apps).toEqual([]);
    expect((await call("POST", `/api/conversations/${appId}/hosting/checkout`)).json().error).toBe("HOSPEDAGEM_JA_CONTRATADA");
    // com hospedagem ativa, atualizar a publicação é livre
    expect((await call("POST", `/api/conversations/${appId}/publish`)).statusCode).toBe(200);
  });

  it("cancelar mantém no ar até o fim do período; vencida, o app sai do ar", async () => {
    expect((await call("DELETE", `/api/conversations/${appId}/hosting`)).statusCode).toBe(200);
    expect(stripeCalls.update.at(-1)).toEqual({ id: "sub_h1", cancel_at_period_end: true });
    expect((await call("GET", `/api/conversations/${appId}`)).json().hosting).toEqual(expect.objectContaining({ active: true, renews: false }));
    expect((await app.inject({ method: "GET", url: `/p/${slug}` })).statusCode).toBe(200);

    await pool.query("update conversations set hosting_paid_until = now() - interval '10 days' where id = $1", [appId]);
    const page = await app.inject({ method: "GET", url: `/p/${slug}` });
    expect(page.statusCode).toBe(402);
    expect(page.body).toContain("App fora do ar");
    const rec = await app.inject({ method: "POST", url: `/apps/live/${slug}/records/pedidos`, headers: { "content-type": "application/json" }, payload: JSON.stringify({ data: { item: "x" } }) });
    expect(rec.statusCode).toBe(404);
    expect((await call("POST", `/api/conversations/${appId}/publish`)).json().error).toBe("HOSPEDAGEM_NECESSARIA");
    // renovou: volta ao ar
    await pool.query("update conversations set hosting_paid_until = now() + interval '20 days' where id = $1", [appId]);
  });

  it("download exige créditos pagos (os grátis do dia não servem)", async () => {
    expect((await call("GET", `/api/conversations/${appId}`)).json().download).toEqual({ price: CONFIG.downloadCredits, unlocked: false });
    const r = await call("POST", `/api/conversations/${appId}/download`);
    expect(r.statusCode).toBe(402);
    expect(r.json()).toEqual(expect.objectContaining({ error: "SALDO_INSUFICIENTE", needed: CONFIG.downloadCredits, available: 0 }));
  });

  it("cobra uma vez por versão e entrega o HTML", async () => {
    await engine.grantTopup(wid, 20, "pay_dl_1");
    const r = await call("POST", `/api/conversations/${appId}/download`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    const body = r.json();
    expect(body.charged).toBe(CONFIG.downloadCredits);
    expect(body.version).toBe(1);
    expect(body.filename).toMatch(/\.html$/);
    const stored = await pool.query("select artifact_html from conversations where id = $1", [appId]);
    expect(body.html).toBe(stored.rows[0].artifact_html);
    expect(body.balance.general).toBe(20 - CONFIG.downloadCredits);

    const again = (await call("POST", `/api/conversations/${appId}/download`)).json();
    expect(again.charged).toBe(0);
    expect(again.balance.general).toBe(20 - CONFIG.downloadCredits);
    expect((await call("GET", `/api/conversations/${appId}`)).json().download.unlocked).toBe(true);

    const usage = await pool.query("select credits, real_cost_brl from action_usage where workspace_id = $1 and task_type = 'download'", [wid]);
    expect(usage.rows).toEqual([{ credits: CONFIG.downloadCredits, real_cost_brl: 0 }]);
  });

  it("versão nova cobra de novo, uma vez só mesmo com cliques simultâneos", async () => {
    await call("POST", `/api/conversations/${appId}/messages`, { content: "Mude a cor do botão para azul" });
    const conv = (await call("GET", `/api/conversations/${appId}`)).json();
    expect(conv.artifactVersion).toBe(2);
    expect(conv.download.unlocked).toBe(false);
    const [a, b] = await Promise.all([call("POST", `/api/conversations/${appId}/download`), call("POST", `/api/conversations/${appId}/download`)]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(a.json().charged + b.json().charged).toBe(CONFIG.downloadCredits);
    const debits = await pool.query("select sum(amount)::float as s from credit_ledger where action_id = $1 and type = 'debit'", [`dl_${appId}_v2`]);
    expect(debits.rows[0].s).toBe(-CONFIG.downloadCredits);
  });

  it("GitHub: cobra uma vez por versão e envia o código", async () => {
    const before = (await call("GET", "/api/me")).json().balance.general;
    const token = "ghp_" + "a".repeat(36);
    const r = await call("POST", `/api/conversations/${appId}/github`, { token, repo: "ana/loja" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual(expect.objectContaining({ ok: true, commitUrl: "https://github.com/ana/loja/commit/abc123", version: 2, charged: CONFIG.githubCredits }));
    expect(r.json().balance.general).toBe(before - CONFIG.githubCredits);
    const put = gh.calls.at(-1)!;
    expect(put.url).toBe("https://api.github.com/repos/ana/loja/contents/index.html");
    expect((put.init!.headers as any).authorization).toBe(`Bearer ${token}`);
    const body = JSON.parse(String(put.init!.body));
    const stored = await pool.query("select artifact_html from conversations where id = $1", [appId]);
    expect(Buffer.from(body.content, "base64").toString("utf8")).toBe(stored.rows[0].artifact_html);
    expect(body.branch).toBe("main");
    expect(body.sha).toBeUndefined();

    // de novo, mesma versão: não cobra e atualiza o arquivo existente (sha)
    gh.getStatus = 200;
    gh.getSha = "sha_antigo";
    const again = (await call("POST", `/api/conversations/${appId}/github`, { token, repo: "ana/loja", branch: "dohko", path: "app/index.html" })).json();
    expect(again.charged).toBe(0);
    expect(JSON.parse(String(gh.calls.at(-1)!.init!.body))).toEqual(expect.objectContaining({ sha: "sha_antigo", branch: "dohko" }));
    expect((await call("GET", `/api/conversations/${appId}`)).json().github).toEqual({ price: CONFIG.githubCredits, unlocked: true, lastRepo: "ana/loja" });

    // o token nunca fica salvo
    const log = await pool.query("select meta from audit_log where action = 'app.github'");
    expect(JSON.stringify(log.rows)).not.toContain(token);
    expect(log.rows[0].meta).toEqual(expect.objectContaining({ repo: "ana/loja", version: 2 }));
  });

  it("GitHub: recusa do GitHub não cobra; entrada inválida é recusada", async () => {
    await call("POST", `/api/conversations/${appId}/messages`, { content: "Agora deixe o fundo branco" });
    const before = (await call("GET", "/api/me")).json().balance.general;
    gh.getStatus = 401;
    const r = await call("POST", `/api/conversations/${appId}/github`, { token: "ghp_" + "b".repeat(36), repo: "ana/loja" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("GITHUB_TOKEN_INVALIDO");
    expect((await call("GET", "/api/me")).json().balance.general).toBe(before);
    expect((await pool.query("select 1 from credit_holds where action_id = $1", [`gh_${appId}_v3`])).rowCount).toBe(0);
    gh.getStatus = 404;
    expect((await call("POST", `/api/conversations/${appId}/github`, { token: "ghp_" + "b".repeat(36), repo: "../etc" })).statusCode).toBe(400);
    expect((await call("POST", `/api/conversations/${appId}/github`, { token: "ghp_" + "b".repeat(36), repo: "ana/loja", path: "../x.html" })).statusCode).toBe(400);
  });

  it("não baixa conversa de chat nem app de outra pessoa", async () => {
    const chat = await newConv("chat");
    expect((await call("POST", `/api/conversations/${chat}/download`)).json().error).toBe("NADA_PARA_BAIXAR");
    expect((await call("POST", `/api/conversations/${appId}/download`, undefined, other)).statusCode).toBe(404);
  });
});
