import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";
import type { CreditEngine } from "../credits/engine.js";
import { InsufficientCreditsError } from "../credits/engine.js";
import { ceil2, creditsFor, realCostBRL } from "../credits/pricing.js";
import { isBusinessPlan } from "../credits/plans.js";
import type { ModelCatalog } from "../llm/models.js";
import { CHAT_SYSTEM } from "../llm/prompts.js";
import { approxInputTokens, approxTokens, type ChatMsg, type LLMProvider } from "../llm/provider.js";
import { routeTier } from "../llm/router.js";
import { expertSystemPrompt, loadExpertContext } from "./experts.js";

/**
 * Integração com outros apps da Dohko (ex.: Conselheiro IA do Dohko Accountant).
 * Rotas sob /workspaces: exigem x-api-key (hook das rotas internas em app.ts).
 * Cada pergunta segue o motor de créditos (reserve → settle | release) do workspace.
 */
export async function integrationRoutes(app: FastifyInstance, d: { pool: pg.Pool; engine: CreditEngine; catalog: ModelCatalog; provider: LLMProvider }) {
  const { pool, engine, catalog } = d;

  app.get("/workspaces/:wid/experts", async (req) => {
    const { wid } = z.object({ wid: z.string() }).parse(req.params);
    const r = await pool.query(
      `select e.id, e.name, e.emoji, e.description, e.model, (select count(*)::int from attachments a where a.expert_id = e.id) as files
       from experts e where e.workspace_id = $1 order by e.updated_at desc`,
      [wid],
    );
    return r.rows;
  });

  app.post("/workspaces/:wid/experts/:eid/ask", async (req, reply) => {
    const { wid, eid } = z.object({ wid: z.string(), eid: z.string() }).parse(req.params);
    const b = z
      .object({
        question: z.string().trim().min(1).max(8_000),
        context: z.string().max(40_000).default(""),
        history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8_000) })).max(16).default([]),
        source: z.string().max(60).default("integração"),
      })
      .parse(req.body);

    const own = await pool.query("select e.created_by, w.plan_id from experts e join workspaces w on w.id = e.workspace_id where e.id = $1 and e.workspace_id = $2", [eid, wid]);
    if (!own.rowCount) return reply.code(404).send({ error: "ESPECIALISTA_NAO_ENCONTRADO" });
    const expert = (await loadExpertContext(pool, eid))!;
    const business = isBusinessPlan(own.rows[0].plan_id);

    let system = expertSystemPrompt(CHAT_SYSTEM, expert);
    if (b.context) system += `\n\nContexto enviado pelo app ${b.source} (dados do sistema agora; use os números daqui quando a pergunta for sobre a empresa):\n<contexto_do_app>\n${b.context}\n</contexto_do_app>`;
    const history: ChatMsg[] = [];
    for (const h of b.history) {
      if (!history.length && h.role !== "user") continue;
      const last = history[history.length - 1];
      if (last && last.role === h.role) last.content += "\n\n" + h.content;
      else history.push({ role: h.role, content: h.content });
    }
    if (history.length && history[history.length - 1].role === "user") history.pop();
    const messages: ChatMsg[] = [{ role: "system", content: system }, ...history, { role: "user", content: b.question }];

    let modelId: string;
    let reason: string;
    if (expert.model !== "auto" && catalog.get(expert.model)) {
      modelId = expert.model;
      reason = `padrão do especialista ${expert.name}`;
    } else {
      const histChars = history.reduce((s, m) => s + (m.content as string).length, 0) + b.context.length;
      const r = routeTier(b.question, histChars + expert.knowledge.length);
      modelId = catalog.tierDefault[r.tier];
      reason = r.reason;
    }
    const model = catalog.get(modelId)!;
    const inputTokens = approxInputTokens(messages);
    const expected = creditsFor({ mode: "chat", calls: [{ model: modelId, inputTokens, outputTokens: 900 }] });
    const reserve = ceil2(Math.max(expected * 1.5, 0.05));
    const actionId = `act_${randomUUID()}`;

    await engine.grantDaily(wid);
    try {
      await engine.reserve(wid, actionId, "chat", reserve);
    } catch (e) {
      if (!(e instanceof InsufficientCreditsError)) throw e;
      if (e.available >= expected) await engine.reserve(wid, actionId, "chat", e.available);
      else return reply.code(402).send({ error: "SALDO_INSUFICIENTE", needed: expected, available: e.available });
    }

    let output = "";
    let usage: { inputTokens: number; outputTokens: number; costUSD?: number } | null = null;
    let failure: unknown = null;
    try {
      usage = await d.provider.stream(
        { model: model.providerModel, messages, maxTokens: 4_000, signal: AbortSignal.timeout(110_000), privacy: business },
        (t) => {
          output += t;
        },
      );
    } catch (e) {
      failure = e;
    }
    if (!output) {
      await engine.release(wid, actionId);
      req.log.error(failure, "integração: falha no provedor");
      return reply.code(502).send({ error: "FALHA_NO_MODELO", message: "O modelo não respondeu. Nenhum crédito foi cobrado." });
    }
    const u = usage ?? { inputTokens, outputTokens: approxTokens(output) };
    const usageEvent = { mode: "chat" as const, calls: [{ model: model.id, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUSD: u.costUSD }] };
    const settle = await engine.settle(wid, actionId, usageEvent);
    await pool.query(
      `insert into action_usage (action_id, workspace_id, mode, task_type, input_tokens, output_tokens, tool_cost_usd, real_cost_brl, credits, writeoff, user_id)
       values ($1,$2,'chat',$3,$4,$5,0,$6,$7,$8,$9) on conflict do nothing`,
      [actionId, wid, `integracao:${b.source}:${model.id}`.slice(0, 120), u.inputTokens, u.outputTokens, realCostBRL(usageEvent), settle.charged, settle.writeoff, own.rows[0].created_by],
    );
    return { answer: output.trim(), model: { id: model.id, label: model.label }, reason, credits: settle.charged, expert: { id: eid, name: expert.name } };
  });
}
