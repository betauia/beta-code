export const prerender = false;

import { getCurrentUser } from "../../../lib/session";
import { getSubmissionCode } from "../../../lib/submissions";

// GET /api/admin/submission?id=N -> the submitted source code (admin only)
export async function GET({ request, url }: { request: Request; url: URL }) {
  const user = await getCurrentUser(request);
  if (!user || !user.is_admin) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  const id = Number(url.searchParams.get("id"));
  const row = id ? await getSubmissionCode(id) : null;
  if (!row) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  return new Response(JSON.stringify(row), { headers: { "Content-Type": "application/json" } });
}
