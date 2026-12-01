export const prerender = false;

import { getCurrentUser, createSession, createSessionCookie, deleteUserSessions } from "../../../lib/session";
import { verifyUser, setPassword } from "../../../lib/users";
import { rateLimit, tooMany } from "../../../lib/security";

const json = (o: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...headers } });

// POST /api/user/change-password { current, password }
// Logs out every other device and keeps this one logged in with a fresh session.
export async function POST({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user) return json({ error: "Not logged in" }, 401);
  if (user.is_admin) return json({ error: "The admin password is set with ADMIN_PASSWORD in the server's .env" }, 403);

  // the current password is checked, so this endpoint must not be a free password-guessing oracle
  if (!(await rateLimit(`chpw:${user.id}`, 5, 900))) return tooMany();

  const body = await request.json().catch(() => ({}));
  const current = String(body?.current ?? "");
  const password = String(body?.password ?? "");
  if (password.length < 6 || password.length > 128) return json({ error: "New password must be 6-128 characters" }, 400);
  if (current.length > 128 || !(await verifyUser(user.username, current))) return json({ error: "Current password is wrong" }, 403);

  await setPassword(user.id, password);
  await deleteUserSessions(user.id);
  const cookie = createSessionCookie(await createSession(user.id));
  return json({ success: true }, 200, { "Set-Cookie": cookie });
}
