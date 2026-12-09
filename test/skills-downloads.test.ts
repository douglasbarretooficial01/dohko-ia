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
  const app = buildApp({ pool, engine, apiKey: "k".repeat(20), catalog: new ModelCatalog(), provider, sessionSecret: "s".repeat(40) });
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
  it("app publicado aparece em Meus apps no ar", async () => {
    appId = await newConv("build");
    expect((await call("POST", `/api/conversations/${appId}/template`, { template: "cardapio" })).statusCode).toBe(200);
    expect((await call("GET", "/api/apps")).json()).toEqual([]);
    const pub = (await call("POST", `/api/conversations/${appId}/publish`)).json();
    const apps = (await call("GET", "/api/apps")).json();
    expect(apps).toHaveLength(1);
    expect(apps[0]).toEqual(expect.objectContaining({ id: appId, slug: pub.slug, url: `/p/${pub.slug}`, publishedVersion: 1, currentVersion: 1, records: 0 }));
    expect((await call("GET", "/api/apps", undefined, other)).json()).toEqual([]);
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

  it("não baixa conversa de chat nem app de outra pessoa", async () => {
    const chat = await newConv("chat");
    expect((await call("POST", `/api/conversations/${chat}/download`)).json().error).toBe("NADA_PARA_BAIXAR");
    expect((await call("POST", `/api/conversations/${appId}/download`, undefined, other)).statusCode).toBe(404);
  });
});
