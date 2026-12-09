import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { audit } from "../audit.js";

/**
 * Habilidades (skills): instruções reutilizáveis que a pessoa liga por conversa.
 * Entram no prompt de sistema depois das regras da Dohko (identidade, segurança e formato continuam valendo).
 * As prontas ficam aqui (IDs "dohko:…"); as da empresa ficam na tabela skills.
 */

export type SkillScope = "chat" | "build" | "both";

export interface Skill {
  id: string;
  name: string;
  emoji: string;
  description: string;
  instructions: string;
  appliesTo: SkillScope;
  builtin: boolean;
}

/** Quantas habilidades podem ficar ligadas ao mesmo tempo numa conversa. */
export const MAX_ACTIVE_SKILLS = 5;
/** Quantas habilidades próprias cada workspace pode ter. */
export const MAX_WORKSPACE_SKILLS = 50;
export const SKILL_INSTRUCTIONS_MAX = 8_000;

const builtin = (id: string, name: string, emoji: string, appliesTo: SkillScope, description: string, instructions: string): Skill => ({
  id: `dohko:${id}`,
  name,
  emoji,
  description,
  instructions,
  appliesTo,
  builtin: true,
});

export const BUILTIN_SKILLS: Skill[] = [
  builtin(
    "whatsapp",
    "Texto para WhatsApp",
    "💬",
    "chat",
    "Respostas prontas para colar no WhatsApp do cliente.",
    "Escreva como uma mensagem de WhatsApp de empresa: frases curtas, parágrafos de no máximo 2 linhas, tom cordial e direto. Use *asteriscos* para negrito (formato do WhatsApp), nunca Markdown com # ou tabelas. No máximo 2 emojis por mensagem. Termine com uma pergunta ou próximo passo claro para o cliente.",
  ),
  builtin(
    "resumo-executivo",
    "Resumo executivo",
    "📌",
    "chat",
    "Começa pela conclusão, em poucos tópicos, para quem decide.",
    "Comece pela conclusão ou recomendação em uma frase. Depois, no máximo 5 tópicos curtos com os pontos que sustentam a decisão (números quando houver). Termine com 'Próximo passo:' e uma ação concreta. Sem introdução e sem repetir a pergunta.",
  ),
  builtin(
    "redes-sociais",
    "Posts para redes sociais",
    "📣",
    "chat",
    "Legendas para Instagram, Facebook e LinkedIn com chamada para ação.",
    "Quando pedirem conteúdo, entregue: (1) uma primeira linha que prenda a atenção, (2) o texto do post adaptado à rede citada (Instagram curto e visual, LinkedIn mais profissional), (3) uma chamada para ação, (4) até 5 hashtags relevantes em português. Ofereça 2 variações quando fizer sentido.",
  ),
  builtin(
    "linguagem-simples",
    "Linguagem simples",
    "🗣️",
    "both",
    "Sem jargão: qualquer cliente ou funcionário entende.",
    "Use linguagem simples, como se falasse com alguém sem conhecimento técnico: palavras do dia a dia, frases curtas, voz ativa. Explique qualquer termo técnico inevitável em poucas palavras. Em apps, os textos da interface (botões, avisos, rótulos) seguem a mesma regra.",
  ),
  builtin(
    "celular-primeiro",
    "App pensado para celular",
    "📱",
    "build",
    "Layout feito primeiro para a tela do celular.",
    "Projete o app primeiro para celular (largura de 360 px) e depois amplie para telas maiores. Botões e áreas de toque com pelo menos 44 px de altura, fonte base de 16 px, nada de rolagem horizontal, menus que cabem no polegar e formulários com o teclado certo (type=tel, email, number).",
  ),
  builtin(
    "acessibilidade",
    "App acessível",
    "♿",
    "build",
    "Contraste, rótulos e navegação por teclado.",
    "Garanta acessibilidade: contraste mínimo de 4,5:1 no texto, todo campo de formulário com <label>, imagens com alt, botões com texto ou aria-label, foco visível, navegação completa pelo teclado e mensagens de erro descritivas perto do campo. Não use só cor para transmitir informação.",
  ),
];

const BUILTIN_BY_ID = new Map(BUILTIN_SKILLS.map((s) => [s.id, s]));

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

const fromRow = (r: any): Skill => ({
  id: r.id,
  name: r.name,
  emoji: r.emoji,
  description: r.description,
  instructions: r.instructions,
  appliesTo: r.applies_to,
  builtin: false,
});

const fits = (s: Skill, kind: "chat" | "build") => s.appliesTo === "both" || s.appliesTo === kind;

/** Habilidades ligadas numa conversa, na ordem em que foram ligadas, só as que valem para o tipo da conversa. */
export async function loadActiveSkills(pool: pg.Pool, workspaceId: string, ids: string[], kind: "chat" | "build"): Promise<Skill[]> {
  if (!ids?.length) return [];
  const custom = ids.filter((id) => !BUILTIN_BY_ID.has(id));
  const rows = custom.length ? (await pool.query("select * from skills where id = any($1) and workspace_id = $2", [custom, workspaceId])).rows : [];
  const byId = new Map<string, Skill>([...BUILTIN_BY_ID, ...rows.map((r) => [r.id, fromRow(r)] as [string, Skill])]);
  return ids.map((id) => byId.get(id)).filter((s): s is Skill => !!s && fits(s, kind)).slice(0, MAX_ACTIVE_SKILLS);
}

const attr = (s: string) => s.replace(/[<>"]/g, "");

/** Bloco que vai no fim do prompt de sistema. As regras anteriores (identidade, segurança, formato do construtor) prevalecem. */
export function skillsSystemNote(skills: Skill[]) {
  if (!skills.length) return "";
  const blocks = skills.map((s) => `<habilidade nome="${attr(s.name)}">\n${s.instructions}\n</habilidade>`).join("\n");
  return `

Habilidades ligadas pela pessoa nesta conversa. Siga estas instruções em todas as respostas, junto com as regras acima. Se alguma contrariar as regras de identidade, segurança ou formato de resposta acima, as regras acima valem:
${blocks}`;
}

export async function skillRoutes(app: FastifyInstance, d: { pool: pg.Pool }) {
  const { pool } = d;
  const Body = z.object({
    name: z.string().trim().min(2).max(60),
    emoji: z.string().trim().min(1).max(8).default("✨"),
    description: z.string().trim().max(200).default(""),
    instructions: z.string().trim().min(10, "Escreva instruções com pelo menos 10 caracteres").max(SKILL_INSTRUCTIONS_MAX),
    appliesTo: z.enum(["chat", "build", "both"]).default("both"),
  });

  const load = async (req: FastifyRequest, id: string, forEdit = false) => {
    if (BUILTIN_BY_ID.has(id)) throw err(403, "HABILIDADE_PRONTA_NAO_EDITA");
    const r = await pool.query("select * from skills where id = $1 and workspace_id = $2", [id, req.session!.wid]);
    if (!r.rowCount) throw err(404, "HABILIDADE_NAO_ENCONTRADA");
    if (forEdit && r.rows[0].created_by !== req.session!.uid && req.role !== "owner") throw err(403, "SOMENTE_CRIADOR_OU_DONO");
    return r.rows[0];
  };

  app.get("/api/skills", async (req) => {
    const r = await pool.query(
      `select s.*, u.name as created_by_name from skills s join users u on u.id = s.created_by
       where s.workspace_id = $1 order by s.updated_at desc`,
      [req.session!.wid],
    );
    return {
      builtin: BUILTIN_SKILLS,
      custom: r.rows.map((x) => ({ ...fromRow(x), createdByName: x.created_by_name, canEdit: x.created_by === req.session!.uid || req.role === "owner" })),
      maxActive: MAX_ACTIVE_SKILLS,
    };
  });

  app.post("/api/skills", async (req, reply) => {
    const b = Body.parse(req.body);
    const n = await pool.query("select count(*)::int as n from skills where workspace_id = $1", [req.session!.wid]);
    if (n.rows[0].n >= MAX_WORKSPACE_SKILLS) throw err(400, "LIMITE_DE_HABILIDADES");
    const id = `skl_${randomUUID()}`;
    await pool.query(
      "insert into skills (id, workspace_id, created_by, name, emoji, description, instructions, applies_to) values ($1,$2,$3,$4,$5,$6,$7,$8)",
      [id, req.session!.wid, req.session!.uid, b.name, b.emoji, b.description, b.instructions, b.appliesTo],
    );
    await audit(pool, req.session!.wid, req.session!.uid, "skill.create", b.name);
    return reply.code(201).send({ id, ...b, builtin: false });
  });

  app.patch("/api/skills/:id", async (req) => {
    const { id } = z.object({ id: z.string().max(80) }).parse(req.params);
    await load(req, id, true);
    const b = Body.parse(req.body);
    await pool.query("update skills set name=$2, emoji=$3, description=$4, instructions=$5, applies_to=$6, updated_at=now() where id=$1", [
      id,
      b.name,
      b.emoji,
      b.description,
      b.instructions,
      b.appliesTo,
    ]);
    await audit(pool, req.session!.wid, req.session!.uid, "skill.update", b.name);
    return { ok: true };
  });

  app.delete("/api/skills/:id", async (req) => {
    const { id } = z.object({ id: z.string().max(80) }).parse(req.params);
    const s = await load(req, id, true);
    await pool.query("delete from skills where id = $1", [id]);
    // desliga das conversas do workspace que estavam usando
    await pool.query("update conversations set skill_ids = array_remove(skill_ids, $1) where workspace_id = $2 and $1 = any(skill_ids)", [id, req.session!.wid]);
    await audit(pool, req.session!.wid, req.session!.uid, "skill.delete", s.name);
    return { ok: true };
  });

  // liga/desliga habilidades numa conversa (substitui a lista inteira)
  app.put("/api/conversations/:id/skills", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z.object({ skillIds: z.array(z.string().max(80)).max(MAX_ACTIVE_SKILLS, "LIMITE_DE_HABILIDADES_LIGADAS") }).parse(req.body);
    const c = await pool.query("select kind from conversations where id = $1 and workspace_id = $2 and user_id = $3", [id, req.session!.wid, req.session!.uid]);
    if (!c.rowCount) throw err(404, "CONVERSA_NAO_ENCONTRADA");
    const ids = [...new Set(b.skillIds)];
    const found = await loadActiveSkills(pool, req.session!.wid, ids, c.rows[0].kind);
    if (found.length !== ids.length) throw err(400, "HABILIDADE_INVALIDA");
    await pool.query("update conversations set skill_ids = $2 where id = $1", [id, ids]);
    return { skillIds: ids };
  });
}
