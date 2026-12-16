export const prerender = false;

import { getCurrentUser } from "../../../lib/session";
import { json } from "../../../lib/http";
import { trackTaskTime } from "../../../lib/users";


export async function POST({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user) return json({ error: "Not logged in" }, 401);

  const body = await request.json().catch(() => ({}));
  const problemId = String(body?.problemId ?? "");
  if (!problemId || problemId.length > 50) return json({ error: "Bad problemId" }, 400);

  await trackTaskTime(user.id, problemId, body?.start === true);
  return json({ ok: true });
}
