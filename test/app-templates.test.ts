import vm from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_TEMPLATES, appTemplateList, findAppTemplate, templateIntro } from "../src/app-templates/index.js";
import { buildApp } from "../src/app.js";
import { CreditEngine } from "../src/credits/engine.js";
import { PostgresRepo } from "../src/credits/pg-repo.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { ModelCatalog } from "../src/llm/models.js";
import { extractHtml } from "../src/llm/prompts.js";
import { MockProvider, type LLMProvider, type StreamOptions } from "../src/llm/provider.js";

const scripts = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const collections = (html: string) => [...html.matchAll(/dohko\.(enviar|listar)\("([^"]+)"/g)].map((m) => ({ op: m[1], name: m[2] }));

describe("modelos de negócio prontos (HTML)", () => {
  it("são os 6 combinados, com chaves únicas", () => {
    expect(APP_TEMPLATES.map((t) => t.key)).toEqual(["salao", "cardapio", "orcamento", "clientes", "estoque", "contatos"]);
    expect(findAppTemplate("cardapio")?.name).toBe("Cardápio com pedido e Pix");
    expect(findAppTemplate("nao-existe")).toBeNull();
    // a lista da tela de escolha não carrega o HTML
    for (const t of appTemplateList()) expect(t).not.toHaveProperty("html");
  });

  for (const t of APP_TEMPLATES) {
    describe(t.name, () => {
      it("é um arquivo HTML completo, em português, com CONFIG no topo", () => {
        expect(t.html.startsWith("<!DOCTYPE html>")).toBe(true);
        expect(t.html).toContain('<html lang="pt-BR">');
        expect(t.html.trimEnd().endsWith("</html>")).toBe(true);
        // CONFIG aparece antes do corpo, para o dono achar fácil
        expect(t.html.indexOf("const CONFIG = {")).toBeGreaterThan(0);
        expect(t.html.indexOf("const CONFIG = {")).toBeLessThan(t.html.indexOf("<body>"));
      });

      it("segue as regras do construtor: sem alert/confirm/prompt, sem backend de fora, sem sobras de template", () => {
        expect(t.html).not.toMatch(/\b(alert|confirm|prompt)\(/);
        expect(t.html).not.toMatch(/firebase|supabase|api[_-]?key/i);
        expect(t.html).not.toContain("${");
        expect(t.html).not.toContain("undefined");
      });

      it("o JavaScript compila", () => {
        const s = scripts(t.html);
        expect(s.length).toBe(2);
        for (const code of s) expect(() => new vm.Script(code)).not.toThrow();
      });

      it("usa só coleções válidas e nunca põe dados pessoais em lista pública", () => {
        const cols = collections(t.html);
        expect(cols.length).toBeGreaterThan(0);
        for (const c of cols) expect(c.name).toMatch(/^[a-z0-9_]{1,40}$/);
        // listar só funciona em publico_*
        for (const c of cols.filter((x) => x.op === "listar")) expect(c.name.startsWith("publico_")).toBe(true);
        // o que vai para publico_* não pode ter nome, telefone, e-mail, CPF ou endereço
        for (const m of t.html.matchAll(/dohko\.enviar\("publico_[a-z0-9_]+",\s*(\{[^}]*\})/g)) {
          expect(m[1]).not.toMatch(/nome|telefone|email|cpf|endereco|responsavel/);
        }
      });

      it("o construtor consegue reabrir e editar o modelo (extração do bloco html)", () => {
        expect(extractHtml(`Pronto!\n\`\`\`html\n${t.html}\n\`\`\``)).toBe(t.html.trim());
      });

      it("a primeira mensagem explica onde ficam os dados e que não gastou créditos", () => {
        const intro = templateIntro(t);
        expect(intro).toContain(t.name);
        expect(intro).toContain("CONFIG");
        expect(intro).toContain("sem gastar créditos");
        expect(intro).not.toContain("<html");
      });
    });
  }

  it("cada modelo usa o que já existe na Dohko (dados, Pix, WhatsApp)", () => {
    const get = (k: string) => findAppTemplate(k)!.html;
    expect(get("salao")).toContain('dohko.listar("publico_horarios")');
    expect(get("salao")).toContain('dohko.enviar("agendamentos"');
    expect(get("cardapio")).toContain("dohko.pix(");
    expect(get("cardapio")).toContain("dohko.qrcode(");
    expect(get("cardapio")).toContain('dohko.enviar("pedidos"');
    expect(get("orcamento")).toContain('dohko.enviar("orcamentos"');
    expect(get("orcamento")).toContain("window.print()");
    expect(get("clientes")).toContain('dohko.enviar("clientes"');
    expect(get("clientes")).toContain("consentimento_lgpd");
    expect(get("estoque")).toContain('dohko.listar("publico_estoque")');
    expect(get("contatos")).toContain('dohko.enviar("contatos"');
    for (const t of APP_TEMPLATES.filter((x) => x.key !== "estoque")) expect(t.html).toContain("dohko.whatsapp(");
  });

  it("validação de CPF do cadastro de clientes confere os dígitos", () => {
    const html = findAppTemplate("clientes")!.html;
    const fn = html.match(/function cpfValido[\s\S]*?\n}\n/)![0];
    const ctx = vm.createContext({ soDigitos: (s: string) => String(s).replace(/\D/g, "") });
    vm.runInContext(fn, ctx);
    const cpfValido = ctx.cpfValido as (v: string) => boolean;
    expect(cpfValido("529.982.247-25")).toBe(true);
    expect(cpfValido("529.982.247-24")).toBe(false);
    expect(cpfValido("111.111.111-11")).toBe(false);
    expect(cpfValido("123")).toBe(false);
  });
});

const DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!DB)("modelos prontos no construtor (/api)", () => {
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
  const call = (method: "GET" | "POST", url: string, body?: unknown, c = cookie) =>
    app.inject({ method, url, headers: { cookie: c, "content-type": "application/json" }, payload: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    await pool.query("drop schema public cascade; create schema public;");
    await migrate(pool, () => {});
    const r = await call("POST", "/api/auth/signup", { name: "Dona Maria", email: "maria@salao.com", password: "senha-forte-1", company: "Salão da Maria" });
    cookie = String(r.headers["set-cookie"]).split(";")[0];
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it("lista os modelos sem o HTML (exige login)", async () => {
    expect((await call("GET", "/api/app-templates", undefined, "")).statusCode).toBe(401);
    const r = await call("GET", "/api/app-templates");
    expect(r.statusCode).toBe(200);
    const list = r.json();
    expect(list).toHaveLength(6);
    expect(list[0]).toEqual(expect.objectContaining({ key: "salao", name: "Salão com agendamento", emoji: "💇" }));
    expect(r.payload).not.toContain("<!DOCTYPE");
  });

  it("aplica o modelo num app vazio: versão 1, título, mensagem e nenhum crédito gasto", async () => {
    const before = (await call("GET", "/api/me")).json().balance.total;
    const id = (await call("POST", "/api/conversations", { kind: "build" })).json().id;
    const r = await call("POST", `/api/conversations/${id}/template`, { template: "salao" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.artifactVersion).toBe(1);
    expect(b.title).toBe("Salão com agendamento");
    expect(b.artifactHtml).toBe(findAppTemplate("salao")!.html);
    expect(b.message.content).toContain("sem gastar créditos");

    const conv = (await call("GET", `/api/conversations/${id}`)).json();
    expect(conv.artifactVersion).toBe(1);
    expect(conv.artifactHtml).toContain("publico_horarios");
    expect(conv.title).toBe("Salão com agendamento");
    expect(conv.messages).toHaveLength(1);
    expect(conv.messages[0]).toEqual(expect.objectContaining({ role: "assistant", credits: null, model: null }));
    expect((await call("GET", "/api/me")).json().balance.total).toBe(before);

    const log = await pool.query("select action, target, meta from audit_log where action = 'app.template'");
    expect(log.rows[0]).toEqual(expect.objectContaining({ target: "Salão com agendamento", meta: { template: "salao" } }));

    // depois do modelo, o chat edita a partir dele (versão 2), e o prompt carrega o app atual
    const edit = await call("POST", `/api/conversations/${id}/messages`, { content: "troque a cor para azul", model: "auto" });
    expect(edit.statusCode).toBe(200);
    expect(lastSystem).toContain("Studio Bela Vista");
    expect(lastSystem).toContain("const CONFIG");
    expect((await call("GET", `/api/conversations/${id}`)).json().artifactVersion).toBe(2);
  });

  it("nunca sobrescreve um app que já tem versão (409) e mantém um título já dado", async () => {
    const id = (await call("POST", "/api/conversations", { kind: "build", title: "Meu delivery" })).json().id;
    const first = await call("POST", `/api/conversations/${id}/template`, { template: "cardapio" });
    expect(first.json().title).toBe("Meu delivery");
    const again = await call("POST", `/api/conversations/${id}/template`, { template: "estoque" });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("APP_JA_TEM_VERSAO");
    expect((await call("GET", `/api/conversations/${id}`)).json().artifactHtml).toContain("Sabor da Casa");
  });

  it("recusa modelo desconhecido, conversa de chat e app de outra pessoa", async () => {
    const appId = (await call("POST", "/api/conversations", { kind: "build" })).json().id;
    const unknown = await call("POST", `/api/conversations/${appId}/template`, { template: "padaria" });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe("MODELO_NAO_ENCONTRADO");

    const chatId = (await call("POST", "/api/conversations", { kind: "chat" })).json().id;
    const chat = await call("POST", `/api/conversations/${chatId}/template`, { template: "salao" });
    expect(chat.statusCode).toBe(400);
    expect(chat.json().error).toBe("MODELO_SO_NO_CONSTRUTOR");

    const other = await call("POST", "/api/auth/signup", { name: "Outro", email: "outro@x.com", password: "senha-forte-2" }, "");
    const otherCookie = String(other.headers["set-cookie"]).split(";")[0];
    const foreign = await call("POST", `/api/conversations/${appId}/template`, { template: "salao" }, otherCookie);
    expect(foreign.statusCode).toBe(404);
    expect((await call("GET", `/api/conversations/${appId}`)).json().artifactVersion).toBe(0);
  });
});
