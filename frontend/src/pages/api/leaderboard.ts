export const prerender = false;

import { getCurrentUser } from "../../lib/session";
import { getStandings, freezeState } from "../../lib/leaderboard";

// GET /api/leaderboard -> live standings for the leaderboard page (polled every few seconds).
// While the leaderboard is frozen, players get no standings at all; only admins see them.
export async function GET({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  const state = await freezeState();
  const hidden = state.frozen && !user?.is_admin;
  const standings = hidden ? [] : await getStandings();
  return new Response(JSON.stringify({ ...state, standings, updatedAt: new Date().toISOString() }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
