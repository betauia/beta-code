import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { POST as signup } from "../src/pages/api/user/signup";
import { POST as login } from "../src/pages/api/user/login";
import { GET as leaderboardApi } from "../src/pages/api/leaderboard";
import { GET as completionsApi } from "../src/pages/api/completions";
import { getStandings, getTaskPoints, dynamicPoints, DYNAMIC_MAX, DYNAMIC_MIN } from "../src/lib/leaderboard";
import { setCompetitionEnd, setScoringMode } from "../src/lib/settings";
import { initTasksTable, getAllTasks } from "../src/lib/tasks";
import { getPool } from "../src/lib/db";
import { redis } from "../src/lib/session";

const BASE = "http://site.test";
let ip = 0;
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];

async function player(name: string) {
  const res = await signup({
    request: new Request(BASE + "/api/user/signup", {
      method: "POST",
      headers: { "content-type": "application/json", host: "site.test" },
      body: JSON.stringify({ username: name, password: "secret1" }),
    }),
    clientAddress: `10.7.0.${++ip}`,
  } as any);
  expect(res.status).toBe(201);
  return cookieOf(res);
}

const get = (handler: any, path: string, cookie?: string) =>
  handler({ request: new Request(BASE + path, { headers: cookie ? { cookie } : {} }) }).then((r: Response) => r.json());

// Give a player a solved task at a chosen time (what the judge + addCompletedTask normally do).
async function solve(username: string, taskId: number, at: string) {
  const pool = (await getPool()) as any;
  const { id } = (await pool.query(`SELECT id FROM users WHERE username = $1`, [username])).rows[0];
  await pool.query(`INSERT INTO task_completions (user_id, task_id, completed_at) VALUES ($1, $2, $3)`, [id, String(taskId), at]);
}

let samePoints: [number, number];
let adminCookie = "";

beforeAll(async () => {
  await initTasksTable();
  // two different tasks worth the same points, so two players can tie
  const tasks = await getAllTasks();
  const byPoints = new Map<number, number[]>();
  for (const t of tasks) byPoints.set(t.points, [...(byPoints.get(t.points) ?? []), t.id]);
  const pair = [...byPoints.values()].find((ids) => ids.length >= 2)!;
  samePoints = [pair[0], pair[1]];

  await player("lb_zed");
  await player("lb_amy");
  await solve("lb_zed", samePoints[0], "2026-01-01T10:00:00Z"); // reached the score FIRST
  await solve("lb_amy", samePoints[1], "2026-01-01T11:00:00Z");

  const res = await login({
    request: new Request(BASE + "/api/user/login", {
      method: "POST",
      headers: { "content-type": "application/json", host: "site.test" },
      body: JSON.stringify({ username: "testadmin", password: "testadmin-pass" }),
    }),
    clientAddress: "10.7.9.9",
  } as any);
  adminCookie = cookieOf(res);
});

afterAll(async () => {
  await setCompetitionEnd(null);
  await ((await getPool()) as any).end();
  await redis.quit();
});

describe("ranking", () => {
  it("breaks a tie by who reached the score first, not by name", async () => {
    const s = await getStandings();
    const zed = s.find((x) => x.username === "lb_zed")!;
    const amy = s.find((x) => x.username === "lb_amy")!;
    expect(zed.points).toBe(amy.points);
    expect(zed.rank).toBeLessThan(amy.rank); // "amy" sorts first alphabetically, but zed was earlier
  });

  it("ranks are 1..n without gaps and admins are not listed", async () => {
    const s = await getStandings();
    expect(s.map((x) => x.rank)).toEqual(s.map((_, i) => i + 1));
    expect(s.some((x) => x.username === "testadmin")).toBe(false);
  });
});

describe("dynamic scoring", () => {
  it("starts every task equal and lowers it per solver, never below the minimum", () => {
    expect(dynamicPoints(0, 10)).toBe(DYNAMIC_MAX);
    expect(dynamicPoints(1, 10)).toBe(DYNAMIC_MAX);
    expect(dynamicPoints(2, 10)).toBe(90);
    expect(dynamicPoints(10, 10)).toBe(DYNAMIC_MAX / 10);
    expect(dynamicPoints(100, 100)).toBe(DYNAMIC_MIN);
  });

  it("switching mode changes everyone's points, and switching back restores them", async () => {
    const fixed = await getStandings();
    await setScoringMode("dynamic");
    try {
      const dyn = await getStandings();
      const points = await getTaskPoints();
      const zed = dyn.find((x) => x.username === "lb_zed")!;
      expect(zed.points).toBe(points.get(String(samePoints[0]))); // one solve = that task's current value
      expect(zed.points).toBeLessThanOrEqual(DYNAMIC_MAX);
    } finally {
      await setScoringMode("fixed");
    }
    expect(await getStandings()).toEqual(fixed);
  });
});

describe("freeze in the last 15 minutes", () => {
  it("hides standings and solves from players, but not from admins", async () => {
    await setCompetitionEnd(new Date(Date.now() + 5 * 60_000).toISOString());
    const playerCookie = await player("lb_peek");

    const forPlayer = await get(leaderboardApi, "/api/leaderboard", playerCookie);
    expect(forPlayer.frozen).toBe(true);
    expect(forPlayer.standings).toEqual([]);
    const anonymous = await get(leaderboardApi, "/api/leaderboard");
    expect(anonymous.standings).toEqual([]);
    const graph = await get(completionsApi, "/api/completions", playerCookie);
    expect(graph.frozen).toBe(true);
    expect(graph.completions).toEqual([]);

    const forAdmin = await get(leaderboardApi, "/api/leaderboard", adminCookie);
    expect(forAdmin.standings.length).toBeGreaterThan(0);
  });

  it("with dynamic scoring, players see task values from when the freeze began", async () => {
    await setCompetitionEnd(new Date(Date.now() + 5 * 60_000).toISOString()); // freeze began 10 min ago
    await setScoringMode("dynamic");
    try {
      const task = String((await getAllTasks()).find((t) => !samePoints.includes(t.id))!.id);
      await player("lb_late1");
      const late2 = await player("lb_late2");
      const now = new Date().toISOString();
      await solve("lb_late1", Number(task), now); // two solves during the freeze lower the value
      await solve("lb_late2", Number(task), now);

      const forPlayer = await get(completionsApi, "/api/completions", late2);
      const forAdmin = await get(completionsApi, "/api/completions", adminCookie);
      expect(forPlayer.pointsById[task]).toBe(DYNAMIC_MAX); // no solves before the freeze
      expect(forAdmin.pointsById[task]).toBeLessThan(DYNAMIC_MAX);
    } finally {
      await setScoringMode("fixed");
    }
  });

  it("is not frozen earlier, and everything is revealed once the competition is over", async () => {
    await setCompetitionEnd(new Date(Date.now() + 60 * 60_000).toISOString());
    const before = await get(leaderboardApi, "/api/leaderboard");
    expect(before.frozen).toBe(false);
    expect(before.standings.length).toBeGreaterThan(0);

    await setCompetitionEnd(new Date(Date.now() - 60_000).toISOString());
    const after = await get(leaderboardApi, "/api/leaderboard");
    expect(after.over).toBe(true);
    expect(after.frozen).toBe(false);
    expect(after.standings.some((x: any) => x.username === "lb_zed")).toBe(true);
    const graph = await get(completionsApi, "/api/completions");
    expect(graph.completions.length).toBeGreaterThan(0);
  });
});
