import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { sdkSource } from "../sdk/source.js";
import { hostingActive } from "../hosting.js";

/**
 * Dados dos apps do construtor.
 * - Público (/apps/...): qualquer pessoa ENVIA registros pelo app; só lê coleções "publico_*".
 *   Sem cookies e com CORS aberto (o app roda em origem isolada).
 * - Dono (/api/conversations/:id/data): vê tudo, apaga, exporta CSV.
 */

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export const APP_DATA_LIMITS = {
  maxRecordBytes: 20_000,
  maxRecords: { test: 1_000, live: 10_000 },
  writesPerMinute: 30,
  listMax: 500,
};

const Collection = z.string().regex(/^[a-z0-9_]{1,40}$/);
const isPublic = (c: string) => c.startsWith("publico_");

export function previewKey(secret: string, conversationId: string) {
  return createHmac("sha256", secret).update(`app-preview:${conversationId}`).digest("hex").slice(0, 32);
}
export const previewApi = (secret: string, conversationId: string, origin = "") =>
  `${origin}/apps/test/${conversationId}/${previewKey(secret, conversationId)}`;

/** Limite simples em memória por IP + app (protege contra robôs enchendo o banco). */
const hits = new Map<string, number[]>();
function rateLimited(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 50_000) hits.clear();
  return recent.length > APP_DATA_LIMITS.writesPerMinute;
}

function cors(reply: FastifyReply) {
  return reply
    .header("access-control-allow-origin", "*")
    .header("access-control-allow-methods", "GET, POST, OPTIONS")
    .header("access-control-allow-headers", "content-type")
    .header("access-control-max-age", "86400");
}

interface AppRef {
  conversationId: string;
  workspaceId: string;
  env: "test" | "live";
}

/** Rotas públicas: ficam FORA do escopo /api (que exige sessão). */
export async function appDataPublicRoutes(app: FastifyInstance, d: { pool: pg.Pool; sessionSecret: string }) {
  const { pool } = d;

  app.get("/sdk.js", async (_req, reply) =>
    reply.type("application/javascript; charset=utf-8").header("cache-control", "public, max-age=300").send(sdkSource()),
  );

  const resolveLive = async (slug: string): Promise<AppRef> => {
    const r = await pool.query("select id, workspace_id, hosting_paid_until from conversations where published_slug = $1", [slug]);
    // app sem hospedagem ativa está fora do ar: não recebe nem mostra dados
    if (!r.rowCount || !hostingActive(r.rows[0])) throw err(404, "APP_NAO_ENCONTRADO");
    return { conversationId: r.rows[0].id, workspaceId: r.rows[0].workspace_id, env: "live" };
  };
  const resolveTest = async (id: string, key: string): Promise<AppRef> => {
    const expected = Buffer.from(previewKey(d.sessionSecret, id));
    const got = Buffer.from(key);
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) throw err(404, "APP_NAO_ENCONTRADO");
    const r = await pool.query("select id, workspace_id from conversations where id = $1 and kind = 'build'", [id]);
    if (!r.rowCount) throw err(404, "APP_NAO_ENCONTRADO");
    return { conversationId: id, workspaceId: r.rows[0].workspace_id, env: "test" };
  };

  const create = async (ref: AppRef, req: FastifyRequest, reply: FastifyReply) => {
    cors(reply);
    const { collection } = z.object({ collection: Collection }).parse(req.params);
    const { data } = z.object({ data: z.record(z.string(), z.unknown()) }).parse(req.body);
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json) > APP_DATA_LIMITS.maxRecordBytes) throw err(413, "DADOS_GRANDES_DEMAIS");
    if (rateLimited(`${req.ip}:${ref.conversationId}`)) throw err(429, "MUITOS_ENVIOS");
    const count = await pool.query("select count(*)::int as n from app_records where conversation_id = $1 and env = $2", [ref.conversationId, ref.env]);
    if (count.rows[0].n >= APP_DATA_LIMITS.maxRecords[ref.env]) throw err(409, "LIMITE_DE_REGISTROS");
    const id = `rec_${randomUUID()}`;
    await pool.query(
      "insert into app_records (id, workspace_id, conversation_id, env, collection, data) values ($1, $2, $3, $4, $5, $6)",
      [id, ref.workspaceId, ref.conversationId, ref.env, collection, json],
    );
    return reply.code(201).send({ id });
  };

  const list = async (ref: AppRef, req: FastifyRequest, reply: FastifyReply) => {
    cors(reply);
    const { collection } = z.object({ collection: Collection }).parse(req.params);
    if (!isPublic(collection)) throw err(403, "COLECAO_PRIVADA");
    const r = await pool.query(
      "select id, data, created_at from app_records where conversation_id = $1 and env = $2 and collection = $3 order by created_at desc limit $4",
      [ref.conversationId, ref.env, collection, APP_DATA_LIMITS.listMax],
    );
    return { records: r.rows };
  };

  // CORS: respostas de erro também precisam do cabeçalho, senão o app só vê "falha de rede"
  app.addHook("onSend", async (req, reply) => {
    if (req.url.startsWith("/apps/")) cors(reply);
  });
  app.options("/apps/*", async (_req, reply) => cors(reply).code(204).send());

  app.post("/apps/live/:slug/records/:collection", async (req, reply) =>
    create(await resolveLive(z.object({ slug: z.string().max(80) }).parse(req.params).slug), req, reply),
  );
  app.get("/apps/live/:slug/records/:collection", async (req, reply) =>
    list(await resolveLive(z.object({ slug: z.string().max(80) }).parse(req.params).slug), req, reply),
  );
  const testParams = z.object({ id: z.string().max(60), key: z.string().max(64) });
  app.post("/apps/test/:id/:key/records/:collection", async (req, reply) => {
    const p = testParams.parse(req.params);
    return create(await resolveTest(p.id, p.key), req, reply);
  });
  app.get("/apps/test/:id/:key/records/:collection", async (req, reply) => {
    const p = testParams.parse(req.params);
    return list(await resolveTest(p.id, p.key), req, reply);
  });

}

/** Painel "Dados" do dono: registrado dentro do escopo /api (com sessão). */
export async function appDataOwnerRoutes(app: FastifyInstance, d: { pool: pg.Pool }) {
  const { pool } = d;

  const own = async (req: FastifyRequest, id: string) => {
    const r = await pool.query("select id from conversations where id = $1 and workspace_id = $2 and user_id = $3 and kind = 'build'", [
      id,
      req.session!.wid,
      req.session!.uid,
    ]);
    if (!r.rowCount) throw err(404, "CONVERSA_NAO_ENCONTRADA");
  };
  const Env = z.enum(["test", "live"]).default("test");

  app.get("/api/conversations/:id/data", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const q = z.object({ env: Env, collection: Collection.optional() }).parse(req.query);
    await own(req, id);
    const cols = await pool.query(
      "select collection as name, count(*)::int as count, max(created_at) as last_at from app_records where conversation_id = $1 and env = $2 group by collection order by max(created_at) desc",
      [id, q.env],
    );
    const collection = q.collection ?? cols.rows[0]?.name;
    const records = collection
      ? (
          await pool.query(
            "select id, data, created_at from app_records where conversation_id = $1 and env = $2 and collection = $3 order by created_at desc limit 200",
            [id, q.env, collection],
          )
        ).rows
      : [];
    return { env: q.env, collections: cols.rows, collection: collection ?? null, records };
  });

  app.delete("/api/conversations/:id/data/:recordId", async (req) => {
    const { id, recordId } = z.object({ id: z.string(), recordId: z.string() }).parse(req.params);
    await own(req, id);
    const r = await pool.query("delete from app_records where id = $1 and conversation_id = $2", [recordId, id]);
    if (!r.rowCount) throw err(404, "REGISTRO_NAO_ENCONTRADO");
    return { ok: true };
  });

  app.delete("/api/conversations/:id/data", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await own(req, id);
    // só os dados de teste podem ser apagados de uma vez; os do app publicado, um por um
    const r = await pool.query("delete from app_records where conversation_id = $1 and env = 'test'", [id]);
    return { deleted: r.rowCount };
  });

  app.get("/api/conversations/:id/data.csv", async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const q = z.object({ env: Env, collection: Collection }).parse(req.query);
    await own(req, id);
    const r = await pool.query(
      "select data, created_at from app_records where conversation_id = $1 and env = $2 and collection = $3 order by created_at",
      [id, q.env, q.collection],
    );
    return reply
      .type("text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="${q.collection}.csv"`)
      .send(toCsv(r.rows));
  });
}

/** CSV que o Excel brasileiro abre direto: BOM, ponto e vírgula, uma coluna por campo. */
export function toCsv(rows: { data: Record<string, unknown>; created_at: Date | string }[]) {
  const cols: string[] = [];
  for (const r of rows) for (const k of Object.keys(r.data ?? {})) if (!cols.includes(k)) cols.push(k);
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // evita fórmula maliciosa ao abrir no Excel
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["data_hora", ...cols].map(cell).join(";");
  const lines = rows.map((r) =>
    [new Date(r.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }), ...cols.map((c) => r.data?.[c])].map(cell).join(";"),
  );
  return "﻿" + [head, ...lines].join("\r\n") + "\r\n";
}
