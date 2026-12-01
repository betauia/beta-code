import { getPool } from "./db";
import { migrate } from "./migrate";
import { logError } from "./log";

// Never throws: a failed audit write must not break the admin action.
export async function audit(actor: { id: number; username: string } | null, action: string, detail?: unknown) {
  try {
    await migrate();
    const pool = (await getPool()) as any;
    await pool.query(
      `INSERT INTO audit_log (actor_id, actor, action, detail) VALUES ($1, $2, $3, $4)`,
      [actor?.id ?? null, actor?.username ?? null, action, detail === undefined ? null : JSON.stringify(detail)]
    );
  } catch (e) {
    logError("audit", e);
  }
}

export async function recentAudit(limit = 200, offset = 0) {
  await migrate();
  const pool = (await getPool()) as any;
  return (await pool.query(`SELECT id, at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT $1 OFFSET $2`, [limit, offset])).rows;
}

export async function auditCount(): Promise<number> {
  await migrate();
  const pool = (await getPool()) as any;
  return (await pool.query(`SELECT count(*)::int AS n FROM audit_log`)).rows[0].n;
}
