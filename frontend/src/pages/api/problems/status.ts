export const prerender = false;

import { getCurrentUser } from "../../../lib/session";
import { queue, getSubmissionByJob, finalizeSubmission } from "../../../lib/submissions";

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

export async function GET({ request, url }: { request: Request; url: URL }) {
  const user = await getCurrentUser(request);
  if (!user) return json({ error: "Not logged in" }, 401);

  const jobId = url.searchParams.get("jobId");
  if (!jobId) return json({ error: "Missing jobId" }, 400);

  // Players may only look at their own jobs (results contain test inputs and outputs).
  const sub = await getSubmissionByJob(jobId);
  if (!sub || (sub.user_id !== user.id && !user.is_admin)) return json({ error: "Unknown jobId" }, 404);

  // Read the state FIRST, then fetch the job: fetching the job before the state can hand back a job object
  // from before it finished (no return value) while the state already says "completed".
  const probe = await queue.getJob(jobId);
  if (!probe) return json({ error: "Unknown jobId" }, 404);
  const state = await probe.getState();

  if (state === "completed") {
    const job = (await queue.getJob(jobId)) ?? probe;
    if (!job.returnvalue?.verdict) return json({ state: "active" }); // result not readable yet: ask again
    await finalizeSubmission(jobId, job.returnvalue);
    return json({ state, result: job.returnvalue });
  }
  if (state === "failed") {
    const job = (await queue.getJob(jobId)) ?? probe;
    await finalizeSubmission(jobId, { verdict: "Judge Error" });
    return json({ state, error: job.failedReason });
  }
  return json({ state });
}
