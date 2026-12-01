export const prerender = false;

import { getPool } from "../../lib/db";
import { redis } from "../../lib/session";

// Public, no details: just "is everything up". Point an uptime monitor at it.
export async function GET() {
  const ok = { postgres: false, redis: false };
  try { await ((await getPool()) as any).query("SELECT 1"); ok.postgres = true; } catch {}
  try { ok.redis = (await redis.ping()) === "PONG"; } catch {}
  const healthy = ok.postgres && ok.redis;
  return new Response(JSON.stringify({ ok: healthy, ...ok }), {
    status: healthy ? 200 : 503,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
