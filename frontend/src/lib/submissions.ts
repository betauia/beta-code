import { Queue, QueueEvents } from "bullmq";
import IORedis from "ioredis";
import { getPool } from "./db";
import { migrate } from "./migrate";
import { addCompletedTask } from "./users";
import { logError } from "./log";

const REDIS_URL = process.env.REDIS_URL || import.meta.env?.REDIS_URL;
if (!REDIS_URL) throw new Error("Missing REDIS_URL");

// One shared BullMQ connection for submit/status (BullMQ needs maxRetriesPerRequest: null).
// `as any`: bullmq bundles its own ioredis typings, which differ from ours.
const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null }) as any;
export const queue = new Queue("submissions", { connection });

const db = async () => (await getPool()) as any;

export async function recordSubmission(userId: number, problemId: string, jobId: string, code: string) {
  await migrate();
  await (await db()).query(
    `INSERT INTO submissions (user_id, problem_id, job_id, code) VALUES ($1, $2, $3, $4) ON CONFLICT (job_id) DO NOTHING`,
    [userId, problemId, jobId, code]
  );
  listen();
}

export async function getSubmissionByJob(jobId: string): Promise<{ user_id: number; problem_id: string } | null> {
  await migrate();
  return (await (await db()).query(`SELECT user_id, problem_id FROM submissions WHERE job_id = $1`, [jobId])).rows[0] ?? null;
}

// Called with the trusted result the runner produced. Idempotent: the first call wins.
// An Accepted verdict is what awards the points (the browser is never trusted for that).
export async function finalizeSubmission(jobId: string, result: any) {
  // No verdict means the result is not available (yet): record nothing, so a later call can still decide.
  if (!result?.verdict) return;
  const verdict = String(result.verdict).slice(0, 40);
  // Admin test runs (Tests page) are recorded but never earn tasks.
  const r = await (await db()).query(
    `UPDATE submissions s SET verdict = $2, finished_at = now()
     FROM users u WHERE s.job_id = $1 AND s.verdict IS NULL AND u.id = s.user_id
     RETURNING s.user_id, s.problem_id, u.is_admin`,
    [jobId, verdict]
  );
  const row = r.rows[0];
  if (row && verdict === "Accepted" && !row.is_admin) await addCompletedTask(row.user_id, row.problem_id);
}

export async function hasAccepted(userId: number, problemId: string): Promise<boolean> {
  await migrate();
  return ((await (await db()).query(
    `SELECT 1 FROM submissions WHERE user_id = $1 AND problem_id = $2 AND verdict = 'Accepted' LIMIT 1`,
    [userId, problemId]
  )).rowCount ?? 0) > 0;
}

// Record results even if the player closed the tab before polling. Started once per process.
const g = globalThis as { __betaQueueEvents?: boolean };
function listen() {
  if (g.__betaQueueEvents) return;
  g.__betaQueueEvents = true;
  const events = new QueueEvents("submissions", { connection: new IORedis(REDIS_URL, { maxRetriesPerRequest: null }) as any });
  events.on("completed", async ({ jobId, returnvalue }) => {
    try {
      await finalizeSubmission(jobId, returnvalue);
    } catch (e) {
      logError("submission-events", e);
    }
  });
  events.on("failed", async ({ jobId }) => {
    try {
      await finalizeSubmission(jobId, { verdict: "Judge Error" });
    } catch (e) {
      logError("submission-events", e);
    }
  });
}

export async function recentSubmissions(opts: { userId?: number; limit?: number } = {}) {
  await migrate();
  const r = await (await db()).query(
    `SELECT s.id, s.created_at, s.finished_at, s.problem_id, s.verdict, s.user_id, u.username, t.name AS task_name, length(s.code) AS code_length
     FROM submissions s JOIN users u ON u.id = s.user_id LEFT JOIN tasks t ON t.id::text = s.problem_id
     WHERE ($1::int IS NULL OR s.user_id = $1)
     ORDER BY s.id DESC LIMIT $2`,
    [opts.userId ?? null, opts.limit ?? 200]
  );
  return r.rows;
}

export async function getSubmissionCode(id: number) {
  await migrate();
  return (await (await db()).query(
    `SELECT s.id, s.code, s.verdict, s.created_at, s.problem_id, u.username FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.id = $1`,
    [id]
  )).rows[0] ?? null;
}
