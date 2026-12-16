export const prerender = false;

import { getCurrentUser } from "../../../lib/session";
import { getStandings } from "../../../lib/leaderboard";
import { initUsersTable } from "../../../lib/users";
import { initTasksTable } from "../../../lib/tasks";
import { recentSubmissions } from "../../../lib/submissions";
import { toCsv } from "../../../lib/csv";
import { audit } from "../../../lib/audit";

// GET /api/admin/export?type=leaderboard|submissions  ->  CSV download
export async function GET({ request, url }: { request: Request; url: URL }) {
  const user = await getCurrentUser(request);
  if (!user || !user.is_admin) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });

  await initUsersTable();
  await initTasksTable();
  const type = url.searchParams.get("type");
  let rows: unknown[][];

  if (type === "leaderboard") {
    // same ranking as the leaderboard page (lib/leaderboard.ts)
    const standings = await getStandings();
    rows = [["rank", "username", "points", "tasks_solved", "last_solved_at"], ...standings.map((s) => [s.rank, s.username, s.points, s.solved, s.lastSolvedAt])];
  } else if (type === "submissions") {
    const subs = await recentSubmissions({ limit: 100000 });
    rows = [["id", "time", "username", "task_id", "task", "verdict", "seconds_on_task"], ...subs.map((s: any) => [s.id, s.created_at, s.username, s.problem_id, s.task_name, s.verdict ?? "pending", s.active_seconds])];
  } else {
    return new Response(JSON.stringify({ error: "type must be leaderboard or submissions" }), { status: 400 });
  }

  await audit(user, `export ${type}`);
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${type}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
