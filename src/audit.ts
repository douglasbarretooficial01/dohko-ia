import type pg from "pg";

/** Registra uma ação no histórico do workspace. Nunca derruba a operação principal se falhar. */
export async function audit(
  db: pg.Pool | pg.PoolClient,
  workspaceId: string,
  actorUserId: string | null,
  action: string,
  target?: string | null,
  meta?: Record<string, unknown>,
) {
  try {
    await db.query("insert into audit_log (workspace_id, actor_user_id, action, target, meta) values ($1,$2,$3,$4,$5)", [
      workspaceId,
      actorUserId,
      action,
      target ?? null,
      meta ? JSON.stringify(meta) : null,
    ]);
  } catch (e) {
    console.error("falha ao gravar auditoria", e);
  }
}
