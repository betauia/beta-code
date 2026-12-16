import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { POST as signup } from "../src/pages/api/user/signup";
import { POST as login } from "../src/pages/api/user/login";
import { POST as changePassword } from "../src/pages/api/user/change-password";
import { POST as heartbeat } from "../src/pages/api/problems/heartbeat";
import { GET as status } from "../src/pages/api/problems/status";
import { GET as exportCsv } from "../src/pages/api/admin/export";
import { getCurrentUser, redis } from "../src/lib/session";
import { getPool } from "../src/lib/db";
import { queue, finalizeSubmission, recordSubmission, recentSubmissions } from "../src/lib/submissions";
import { initTasksTable, getAllTasks, createTask, updateTask, deleteTask, createTest, getTestsForTask, updateTest } from "../src/lib/tasks";
import { toCsv } from "../src/lib/csv";
import { migrate } from "../src/lib/migrate";

const BASE = "http://site.test";
let ip = 0;
const freshIp = () => `10.1.0.${++ip}`;
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
const asUser = (cookie: string) => new Request(BASE + "/x", { headers: { cookie } });

function post(handler: any, path: string, body: unknown, cookie?: string, address = freshIp()) {
  const request = new Request(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", host: "site.test", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return handler({ request, clientAddress: address });
}
function get(handler: any, path: string, cookie?: string) {
  const request = new Request(BASE + path, { headers: cookie ? { cookie } : {} });
  return handler({ request, url: new URL(request.url) });
}

async function newPlayer(name: string, pw = "secret1") {
  const res = await post(signup, "/api/user/signup", { username: name, password: pw });
  expect(res.status).toBe(201);
  const cookie = cookieOf(res);
  const user = await getCurrentUser(asUser(cookie));
  return { cookie, id: user!.id, name, pw };
}

// A stale task from an older version of the app, sitting on the id the JSON import wants.
beforeAll(async () => {
  await migrate();
  await ((await getPool()) as any).query(`INSERT INTO tasks (id, name) VALUES (1, 'stale leftover')`);
});

afterAll(async () => {
  await queue.close();
  await ((await getPool()) as any).end();
  await redis.quit();
});

describe("points can only be earned by an Accepted verdict from the runner", () => {
  it("an Accepted verdict awards the task once, and only that verdict does", async () => {
    const p = await newPlayer("solver");
    const pool = (await getPool()) as any;
    for (const [job, problem] of [["job-wa", "1"], ["job-ok", "2"]]) {
      await pool.query(`INSERT INTO submissions (user_id, problem_id, job_id, code) VALUES ($1, $2, $3, 'x')`, [p.id, problem, job]);
    }
    await finalizeSubmission("job-wa", { verdict: "Wrong Answer" });
    await finalizeSubmission("job-ok", { verdict: "Accepted" });
    await finalizeSubmission("job-ok", { verdict: "Accepted" }); // replay: no double award
    await finalizeSubmission("job-wa", { verdict: "Accepted" }); // already finalized: can't be flipped

    expect((await getCurrentUser(asUser(p.cookie)))!.completed_tasks).toEqual(["2"]);
  });

  it("a result without a verdict is ignored, so the real verdict can still arrive", async () => {
    const p = await newPlayer("racer");
    const pool = (await getPool()) as any;
    await pool.query(`INSERT INTO submissions (user_id, problem_id, job_id, code) VALUES ($1, '3', 'job-race', 'x')`, [p.id]);
    await finalizeSubmission("job-race", undefined); // e.g. a stale job object read before the job finished
    await finalizeSubmission("job-race", {});
    expect((await getCurrentUser(asUser(p.cookie)))!.completed_tasks).toEqual([]);
    await finalizeSubmission("job-race", { verdict: "Accepted" });
    expect((await getCurrentUser(asUser(p.cookie)))!.completed_tasks).toEqual(["3"]);
  });

  it("players cannot read other players' job results", async () => {
    const a = await newPlayer("owner");
    const b = await newPlayer("snoop");
    const pool = (await getPool()) as any;
    await pool.query(`INSERT INTO submissions (user_id, problem_id, job_id, code) VALUES ($1, '1', 'job-private', 'x')`, [a.id]);
    expect((await get(status, "/api/problems/status?jobId=job-private", b.cookie)).status).toBe(404);
    expect((await get(status, "/api/problems/status?jobId=job-private")).status).toBe(401);
  });
});

describe("change password", () => {
  it("requires the current password, then rotates sessions", async () => {
    const p = await newPlayer("changer", "oldpass1");
    const other = cookieOf(await post(login, "/api/user/login", { username: "changer", password: "oldpass1" }));

    expect((await post(changePassword, "/api/user/change-password", { current: "nope", password: "newpass1" }, p.cookie)).status).toBe(403);
    expect((await post(changePassword, "/api/user/change-password", { current: "oldpass1", password: "abc" }, p.cookie)).status).toBe(400);

    const res = await post(changePassword, "/api/user/change-password", { current: "oldpass1", password: "newpass1" }, p.cookie);
    expect(res.status).toBe(200);
    const fresh = cookieOf(res);
    expect((await getCurrentUser(asUser(fresh)))?.username).toBe("changer"); // this device stays logged in
    expect(await getCurrentUser(asUser(other))).toBeNull(); // others are logged out
    expect(await getCurrentUser(asUser(p.cookie))).toBeNull();
    expect((await post(login, "/api/user/login", { username: "changer", password: "oldpass1" })).status).toBe(401);
    expect((await post(login, "/api/user/login", { username: "changer", password: "newpass1" })).status).toBe(200);
  });

  it("is not available to the admin account (its password lives in .env)", async () => {
    const cookie = cookieOf(await post(login, "/api/user/login", { username: "testadmin", password: "testadmin-pass" }));
    expect((await post(changePassword, "/api/user/change-password", { current: "testadmin-pass", password: "something1" }, cookie)).status).toBe(403);
  });
});

describe("login lockout", () => {
  it("also caps failures per username across many IPs", async () => {
    await newPlayer("victim2");
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await post(login, "/api/user/login", { username: "victim2", password: "wrong" + i + "x" })).status; // new IP every time
    expect(last).toBe(429);
    expect((await post(login, "/api/user/login", { username: "victim2", password: "secret1" })).status).toBe(429);
  });
});

describe("tasks and tests in Postgres", () => {
  it("imports the old JSON files once, then supports full CRUD with cascade", async () => {
    await initTasksTable();
    const initial = await getAllTasks();
    expect(initial.length).toBeGreaterThan(0);
    expect(initial.find((x) => x.id === 1)?.name).not.toBe("stale leftover");
    const backup = await ((await getPool()) as any).query(`SELECT name FROM tasks_legacy_backup`);
    expect(backup.rows).toEqual([{ name: "stale leftover" }]);
    await initTasksTable(); // second call must not duplicate anything
    expect((await getAllTasks()).length).toBe(initial.length);

    const t = await createTask({ name: "T", description: "d", code_preview: "", points: 10, type: "solve", difficulty: "Easy" });
    expect(t.id).toBeGreaterThan(Math.max(...initial.map((x) => x.id)));
    expect((await updateTask(t.id, { points: 99 }))!.points).toBe(99);

    const test = await createTest({ task_id: t.id, name: "a", input: "1", expected_output: "2", is_hidden: true, data_file_name: "f.txt", data_file_content: "hi" });
    const cleared = await updateTest(test.id, { data_file_name: null, data_file_content: null });
    expect(cleared!.data_file_name).toBeNull();
    expect(cleared!.name).toBe("a"); // untouched fields survive
    expect((await getTestsForTask(t.id)).length).toBe(1);

    expect(await deleteTask(t.id)).toBe(true);
    expect((await getTestsForTask(t.id)).length).toBe(0); // tests go with the task
  });
});

describe("CSV export", () => {
  it("neutralises spreadsheet formulas and escapes quotes", () => {
    expect(toCsv([["=1+1", 'say "hi"', "a,b"]])).toBe(`'=1+1,"say ""hi""","a,b"\r\n`);
  });

  it("is admin only and lists players by points", async () => {
    const p = await newPlayer("viewer");
    expect((await get(exportCsv, "/api/admin/export?type=leaderboard", p.cookie)).status).toBe(403);

    const admin = cookieOf(await post(login, "/api/user/login", { username: "testadmin", password: "testadmin-pass" }));
    const res = await get(exportCsv, "/api/admin/export?type=leaderboard", admin);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const text = await res.text();
    expect(text.split("\r\n")[0]).toBe("rank,username,points,tasks_solved,last_solved_at");
    expect(text).toContain("solver"); // earned task 2 in the test above
    expect(text).not.toContain("testadmin");
    expect((await get(exportCsv, "/api/admin/export?type=bogus", admin)).status).toBe(400);
  });
});

describe("time on task", () => {
  it("adds real time between pings, capped, and skips time away", async () => {
    const p = await newPlayer("timer");
    const pool = (await getPool()) as any;
    const beat = (start = false) => post(heartbeat, "/api/problems/heartbeat", { problemId: "1", start }, p.cookie);
    const ago = (s: number) => pool.query(`UPDATE task_time SET last_seen = now() - $2 * interval '1 second' WHERE user_id = $1`, [p.id, s]);
    const total = async () => (await pool.query(`SELECT active_seconds FROM task_time WHERE user_id = $1`, [p.id])).rows[0].active_seconds;

    expect((await beat(true)).status).toBe(200);
    expect(await total()).toBe(0);
    await ago(15); await beat();
    expect(await total()).toBe(15);
    await ago(600); await beat();      // tab hidden without a ping: capped
    expect(await total()).toBe(35);
    await ago(600); await beat(true);  // came back: nothing added
    expect(await total()).toBe(35);

    // a submission keeps the time at that moment; more time on the page later does not change it
    await recordSubmission(p.id, "1", "job-timer", "x");
    await ago(15); await beat();
    const sub = await pool.query(`SELECT active_seconds FROM submissions WHERE job_id = 'job-timer'`);
    expect(sub.rows[0].active_seconds).toBe(35);
    expect((await recentSubmissions({ userId: p.id }))[0].active_seconds).toBe(35);
    expect((await post(heartbeat, "/api/problems/heartbeat", { problemId: "1" })).status).toBe(401);
  });
});
