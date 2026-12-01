export const prerender = false;

import { getCurrentUser } from "../../../lib/session";
import { recentAudit } from "../../../lib/audit";

export async function GET({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user || !user.is_admin) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  return new Response(JSON.stringify(await recentAudit()), { headers: { "Content-Type": "application/json" } });
}
