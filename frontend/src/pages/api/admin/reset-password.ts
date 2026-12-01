export const prerender = false;

import { getCurrentUser, deleteUserSessions } from "../../../lib/session";
import { setPassword } from "../../../lib/users";

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

// POST /api/admin/reset-password { userId, password } — sets a new password and logs the user out everywhere
export async function POST({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user || !user.is_admin) return json({ error: "Forbidden" }, 403);

  const body = await request.json().catch(() => ({}));
  const userId = Number(body?.userId);
  const password = String(body?.password ?? "");
  if (!userId) return json({ error: "Missing or invalid userId" }, 400);
  if (password.length < 6 || password.length > 128) return json({ error: "Password must be 6-128 characters" }, 400);

  if (!(await setPassword(userId, password))) return json({ error: "User not found (or is an admin)" }, 404);
  await deleteUserSessions(userId);
  return json({ success: true });
}
