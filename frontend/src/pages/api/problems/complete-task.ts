export const prerender = false;

import { getCurrentUser } from "../../../lib/session";
import { hasAccepted } from "../../../lib/submissions";

// Points are awarded on the server when the runner reports "Accepted" (see lib/submissions.ts).
// This endpoint is kept for the existing client; it no longer trusts the browser:
// it only confirms that the player really has an Accepted submission for the task.
export async function POST({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

  if (!user) return json({ error: "Not logged in" }, 401);

  const body = await request.json().catch(() => ({}));
  const problemId = String(body?.problemId ?? "");
  if (!problemId) return json({ error: "Missing problemId" }, 400);

  if (!(await hasAccepted(user.id, problemId))) {
    return json({ error: "No accepted submission for this task" }, 403);
  }
  return json({ success: true, newTask: false });
}
