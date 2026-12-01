export const prerender = false;

import { timingSafeEqual } from "node:crypto";
import { initTasksTable, getTestsForTask } from "../../../lib/tasks";

const RUNNER_SECRET = process.env.RUNNER_SECRET || import.meta.env.RUNNER_SECRET || "";

// Internal endpoint used by the runner to fetch test cases for a task.
// GET /api/tasks/tests?taskId=N
// Protected by a shared secret passed via the Authorization header.
export async function GET({ request }: { request: Request }) {
  // Fail closed: without a configured secret nobody can read the (hidden) test cases.
  const auth = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${RUNNER_SECRET}`;
  const same = auth.length === expected.length && timingSafeEqual(Buffer.from(auth), Buffer.from(expected));
  if (!RUNNER_SECRET || !same) {
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }
  
  await initTasksTable();

  const url = new URL(request.url);
  const taskId = Number(url.searchParams.get("taskId"));
  if (!taskId) {
    return new Response(JSON.stringify({ error: "Missing taskId" }), { status: 400 });
  }

  const tests = await getTestsForTask(taskId);
  return new Response(JSON.stringify(tests), {
    headers: { "Content-Type": "application/json" },
  });
}