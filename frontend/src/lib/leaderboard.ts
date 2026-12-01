import { getPool } from "./db";
import { initUsersTable } from "./users";
import { initTasksTable } from "./tasks";
import { getCompetitionEnd, getScoringMode } from "./settings";

// The leaderboard is hidden for the last FREEZE_MINUTES of the competition and revealed at the end.
export const FREEZE_MINUTES = 15;

// Dynamic scoring: a task nobody has solved is worth DYNAMIC_MAX; each solver lowers it by an equal share,
// so a task every player solved is worth DYNAMIC_MAX / players (never below DYNAMIC_MIN).
// Everyone who solved a task gets its current value, so earlier scores drop when others catch up.
export const DYNAMIC_MAX = 100;
export const DYNAMIC_MIN = 10;
export function dynamicPoints(solvers: number, players: number): number {
  if (solvers <= 1 || players <= 1) return DYNAMIC_MAX;
  return Math.max(DYNAMIC_MIN, Math.round((DYNAMIC_MAX * (players - solvers + 1)) / players));
}

// What each task is worth right now, by task id. The one place points are decided:
// leaderboard, graph, task list and admin pages all read this.
export async function getTaskPoints(): Promise<Map<string, number>> {
  await initUsersTable();
  await initTasksTable();
  const pool = (await getPool()) as any;
  const mode = await getScoringMode();
  const r = await pool.query(`
    SELECT t.id::text AS id, t.points,
           (SELECT COUNT(*) FROM users u WHERE NOT u.is_admin AND t.id::text = ANY(u.completed_tasks))::int AS solvers,
           (SELECT COUNT(*) FROM users u WHERE NOT u.is_admin)::int AS players
    FROM tasks t`);
  return new Map(r.rows.map((x: any) => [x.id, mode === "dynamic" ? dynamicPoints(x.solvers, x.players) : x.points]));
}

export interface Standing {
  rank: number;
  username: string;
  points: number;
  solved: number;
  lastSolvedAt: string | null;
}

export async function freezeState(now = Date.now()) {
  const end = await getCompetitionEnd();
  if (!end) return { frozen: false, over: false, end: null as string | null };
  const msLeft = new Date(end).getTime() - now;
  return { frozen: msLeft > 0 && msLeft <= FREEZE_MINUTES * 60_000, over: msLeft <= 0, end };
}

// The one ranking rule, used by the page, the live endpoint and the CSV export:
// most points first; on a tie, whoever reached their score EARLIER ranks higher; then by name.
// Points come from each player's solved tasks (tasks deleted since then no longer count).
export async function getStandings(): Promise<Standing[]> {
  const taskPoints = await getTaskPoints();
  const pool = (await getPool()) as any;
  const r = await pool.query(`
    SELECT u.username,
           COALESCE(array_agg(t.id::text) FILTER (WHERE t.id IS NOT NULL), '{}') AS solved_ids,
           MAX(tc.completed_at) AS last_solved
    FROM users u
    LEFT JOIN LATERAL unnest(u.completed_tasks) AS ct(task_id) ON TRUE
    LEFT JOIN tasks t ON t.id::text = ct.task_id
    LEFT JOIN task_completions tc ON tc.user_id = u.id AND tc.task_id = ct.task_id AND t.id IS NOT NULL
    WHERE NOT u.is_admin
    GROUP BY u.id`);
  type Row = { username: string; points: number; solved: number; lastSolvedAt: string | null };
  const rows: Row[] = r.rows.map((x: any) => ({
    username: x.username as string,
    points: (x.solved_ids as string[]).reduce((sum, id) => sum + (taskPoints.get(id) ?? 0), 0),
    solved: x.solved_ids.length as number,
    lastSolvedAt: x.last_solved ? new Date(x.last_solved).toISOString() : null,
  }));
  // ISO strings compare correctly as text; players with no solve go last.
  rows.sort((a, b) =>
    b.points - a.points ||
    (a.lastSolvedAt ?? "￿").localeCompare(b.lastSolvedAt ?? "￿") ||
    (a.username < b.username ? -1 : a.username > b.username ? 1 : 0));
  return rows.map((x, i) => ({ rank: i + 1, ...x }));
}
