export const prerender = false;

import { randomUUID } from "node:crypto";
import { hasCompetitionStarted, hasCompetitionEnded } from "../../../lib/settings";
import { getCurrentUser } from "../../../lib/session";
import { rateLimit, tooMany } from "../../../lib/security";
import { initTasksTable, getTaskById } from "../../../lib/tasks";
import { queue, recordSubmission } from "../../../lib/submissions";

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

export async function POST({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user) return json({ error: "Not logged in" }, 401);

  // Admins may test solutions at any time (Tests page); players only while the competition runs.
  if (!user.is_admin) {
    if (!(await hasCompetitionStarted())) return json({ error: "Competition has not started yet" }, 403);
    if (await hasCompetitionEnded()) return json({ error: "Competition has ended" }, 403);
  }

  const body = await request.json().catch(() => ({}));
  const code = String(body?.code ?? "");
  const problemId = String(body?.problemId ?? "");

  if (!code || !problemId) return json({ error: "Missing code/problemId" }, 400);
  if (code.length > 100_000) return json({ error: "Code too large (max 100 KB)" }, 413);

  await initTasksTable();
  if (!/^\d+$/.test(problemId) || !(await getTaskById(Number(problemId)))) {
    return json({ error: "Unknown task" }, 404);
  }

  // 10 submissions/minute per user, and refuse new ones when the runner is backed up
  if (!(await rateLimit(`submit:${user.id}`, 10, 60))) return tooMany();
  if ((await queue.getWaitingCount()) > 300) return json({ error: "Judge is busy, try again in a moment" }, 503);

  // Record first (with our own job id) so a fast result can never arrive before its row exists.
  const jobId = randomUUID();
  await recordSubmission(user.id, problemId, jobId, code);
  await queue.add(
    "run",
    { code, problemId },
    { jobId, removeOnComplete: { count: 2000 }, removeOnFail: { count: 2000 } }
  );

  return json({ jobId });
}
