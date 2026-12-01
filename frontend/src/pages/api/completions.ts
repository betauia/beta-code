export const prerender = false;

import { initUsersTable, initTaskCompletionsTable, getAllCompletions, getAllUsers } from "../../lib/users";
import { initTasksTable } from "../../lib/tasks";
import { getCompetitionStart, getCompetitionEnd } from "../../lib/settings";
import { getCurrentUser } from "../../lib/session";
import { freezeState, getTaskPoints } from "../../lib/leaderboard";

// Data for the score graph on the (public) leaderboard page.
// While the leaderboard is frozen it returns no solves, so the final standings stay secret until the end.
export async function GET({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  await initUsersTable();
  await initTaskCompletionsTable();
  await initTasksTable();

  const { frozen } = await freezeState();
  const hidden = frozen && !user?.is_admin;

  const [completions, pointsById, users] = await Promise.all([
    hidden ? Promise.resolve([]) : getAllCompletions(),
    getTaskPoints(),
    getAllUsers(),
  ]);

  const playerUsernames = users.filter((u) => !u.is_admin).map((u) => u.username);
  const competitionStart = await getCompetitionStart();
  const competitionEnd = await getCompetitionEnd();

  return new Response(
    JSON.stringify({ frozen: hidden, completions, pointsById: Object.fromEntries(pointsById), playerUsernames, competitionStart, competitionEnd }),
    { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
  );
}
