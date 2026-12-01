export const prerender = false;
 
import { getCurrentUser } from "../../../lib/session";
import { getCompetitionStart, setCompetitionStart, getCompetitionEnd, setCompetitionEnd, getScoringMode, setScoringMode } from "../../../lib/settings";
 
async function requireAdmin(request: Request) {
  const user = await getCurrentUser(request);
  if (!user || !user.is_admin) return null;
  return user;
}
 
// GET /api/admin/settings — get current settings
export async function GET({ request }: { request: Request }) {
  const user = await requireAdmin(request);
  if (!user) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
 
  return new Response(JSON.stringify({ competition_start: await getCompetitionStart(), competition_end: await getCompetitionEnd(), scoring_mode: await getScoringMode() }), {
    headers: { "Content-Type": "application/json" },
  });
}
 
// PUT /api/admin/settings — update competition settings
export async function PUT({ request }: { request: Request }) {
  const user = await requireAdmin(request);
  if (!user) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
 
  const body = await request.json().catch(() => ({})); 
   if ("competition_start" in body) {
    const competition_start = body.competition_start ?? null;
    if (competition_start !== null && isNaN(Date.parse(competition_start))) {
      return new Response(JSON.stringify({ error: "Invalid start date format" }), { status: 400 });
    }
    await setCompetitionStart(competition_start);
  }
 
  if ("competition_end" in body) {
    const competition_end = body.competition_end ?? null;
    if (competition_end !== null && isNaN(Date.parse(competition_end))) {
      return new Response(JSON.stringify({ error: "Invalid end date format" }), { status: 400 });
    }
    await setCompetitionEnd(competition_end);
  }

  if ("scoring_mode" in body) {
    if (body.scoring_mode !== "fixed" && body.scoring_mode !== "dynamic") {
      return new Response(JSON.stringify({ error: "Invalid scoring mode" }), { status: 400 });
    }
    await setScoringMode(body.scoring_mode);
  }

  return new Response(JSON.stringify({ success: true, competition_start: await getCompetitionStart(), competition_end: await getCompetitionEnd(), scoring_mode: await getScoringMode() }), {
    headers: { "Content-Type": "application/json" },
  });
}