import { describe, it, expect, afterAll, beforeAll } from "vitest";
import crypto from "node:crypto";
import { POST as signup } from "../src/pages/api/user/signup";
import { POST as login } from "../src/pages/api/user/login";
import { POST as logout } from "../src/pages/api/user/logout";
import { POST as deleteUser } from "../src/pages/api/admin/delete-user";
import { POST as resetPassword } from "../src/pages/api/admin/reset-password";
import { GET as getTests } from "../src/pages/api/tasks/tests";
import { onRequest } from "../src/middleware";
import { getCurrentUser, redis } from "../src/lib/session";
import { getPool } from "../src/lib/db";
import { recentAudit } from "../src/lib/audit";
import { migrate } from "../src/lib/migrate";

const URL_BASE = "http://site.test";
let ipCounter = 0;
const freshIp = () => `10.0.0.${++ipCounter}`;

function post(handler: any, path: string, body: unknown, opts: { cookie?: string; ip?: string; origin?: string } = {}) {
  const request = new Request(URL_BASE + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "site.test",
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
    },
    body: JSON.stringify(body),
  });
  return handler({ request, clientAddress: opts.ip ?? freshIp() });
}

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
const asUser = (cookie: string) => new Request(URL_BASE + "/x", { headers: { cookie } });

// An admin row from an older install (different id, username 'admin') must be taken over, not collide.
beforeAll(async () => {
  await migrate();
  const pool = (await getPool()) as any;
  // test files share one database and may run in any order: start from a known state
  await pool.query(`DELETE FROM users WHERE is_admin`);
  await pool.query(`INSERT INTO users (id, username, password_hash, salt, is_admin) VALUES (9000, 'admin', 'x', 'y', TRUE)`);
});

afterAll(async () => {
  await ((await getPool()) as any).end();
  await redis.quit();
});

describe("signup + login + logout", () => {
  it("full lifecycle", async () => {
    let res = await post(signup, "/api/user/signup", { username: "alice", password: "secret1" });
    expect(res.status).toBe(201);
    const signupCookie = cookieOf(res);
    expect((await getCurrentUser(asUser(signupCookie)))?.username).toBe("alice");

    res = await post(signup, "/api/user/signup", { username: "alice", password: "secret1" });
    expect(res.status).toBe(409);

    res = await post(login, "/api/user/login", { username: "alice", password: "wrong-pass" });
    expect(res.status).toBe(401);

    res = await post(login, "/api/user/login", { username: "alice", password: "secret1" });
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    expect(res.headers.get("set-cookie")).toContain("HttpOnly");

    await logout({ request: asUser(cookie) });
    expect(await getCurrentUser(asUser(cookie))).toBeNull();
  });

  it("rejects bad signup input", async () => {
    expect((await post(signup, "/api/user/signup", { username: "ab", password: "secret1" })).status).toBe(400);
    expect((await post(signup, "/api/user/signup", { username: "bob'; DROP TABLE users;--", password: "secret1" })).status).toBe(400);
    expect((await post(signup, "/api/user/signup", { username: "bobby", password: "x".repeat(200) })).status).toBe(400);
  });

  it("SQL injection in login does not log in or break anything", async () => {
    const res = await post(login, "/api/user/login", { username: "alice' OR '1'='1", password: "' OR '1'='1" });
    expect(res.status).toBe(401);
    expect((await post(login, "/api/user/login", { username: "alice", password: "secret1" })).status).toBe(200);
  });

  it("locks out after 5 failed attempts, even with the right password", async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      expect((await post(login, "/api/user/login", { username: "alice", password: "bad" + i + "xx" }, { ip })).status).toBe(401);
    }
    expect((await post(login, "/api/user/login", { username: "alice", password: "secret1" }, { ip })).status).toBe(429);
  });

  it("rate limits signups per IP", async () => {
    const ip = freshIp();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await post(signup, "/api/user/signup", { username: `spam${i}`, password: "secret1" }, { ip })).status;
    expect(last).toBe(429);
  });

  it("upgrades legacy sha256 passwords to scrypt on login", async () => {
    const pool = (await getPool()) as any;
    const salt = "deadbeefdeadbeefdeadbeefdeadbeef";
    const hash = crypto.createHash("sha256").update("legacy-pw" + salt).digest("hex");
    await pool.query(`INSERT INTO users (username, password_hash, salt) VALUES ('legacy', $1, $2)`, [hash, salt]);
    expect((await post(login, "/api/user/login", { username: "legacy", password: "legacy-pw" })).status).toBe(200);
    const row = (await pool.query(`SELECT password_hash FROM users WHERE username = 'legacy'`)).rows[0];
    expect(row.password_hash.startsWith("scrypt$")).toBe(true);
    expect((await post(login, "/api/user/login", { username: "legacy", password: "legacy-pw" })).status).toBe(200);
  });
});

describe("admin", () => {
  it("logs in from env credentials, not from any default", async () => {
    expect((await post(login, "/api/user/login", { username: "admin", password: "admin123" })).status).toBe(401);
    const res = await post(login, "/api/user/login", { username: "testadmin", password: "testadmin-pass" });
    expect(res.status).toBe(200);
    expect((await getCurrentUser(asUser(cookieOf(res))))?.is_admin).toBe(true);
    const pool = (await getPool()) as any;
    const admins = (await pool.query(`SELECT id, username FROM users WHERE is_admin AND username <> 'admin2'`)).rows;
    expect(admins).toEqual([{ id: 9000, username: "testadmin" }]);
  });

  it("admin routes reject normal users", async () => {
    const cookie = cookieOf(await post(signup, "/api/user/signup", { username: "mallory", password: "secret1" }));
    expect((await post(deleteUser, "/api/admin/delete-user", { userId: 1 }, { cookie })).status).toBe(403);
    expect((await post(resetPassword, "/api/admin/reset-password", { userId: 1, password: "hacked1" }, { cookie })).status).toBe(403);
    expect((await post(resetPassword, "/api/admin/reset-password", { userId: 1, password: "hacked1" })).status).toBe(403);
  });

  it("password reset changes the password and logs the user out everywhere", async () => {
    const victimCookie = cookieOf(await post(signup, "/api/user/signup", { username: "victim", password: "oldpass1" }));
    const adminCookie = cookieOf(await post(login, "/api/user/login", { username: "testadmin", password: "testadmin-pass" }));
    const pool = (await getPool()) as any;
    const id = (await pool.query(`SELECT id FROM users WHERE username = 'victim'`)).rows[0].id;

    const res = await post(resetPassword, "/api/admin/reset-password", { userId: id, password: "newpass1" }, { cookie: adminCookie });
    expect(res.status).toBe(200);
    expect(await getCurrentUser(asUser(victimCookie))).toBeNull();
    expect((await post(login, "/api/user/login", { username: "victim", password: "oldpass1" })).status).toBe(401);
    expect((await post(login, "/api/user/login", { username: "victim", password: "newpass1" })).status).toBe(200);
  });

  it("cannot reset an admin account's password through the API", async () => {
    const adminCookie = cookieOf(await post(login, "/api/user/login", { username: "testadmin", password: "testadmin-pass" }));
    const pool = (await getPool()) as any;
    const id = (await pool.query(
      `INSERT INTO users (username, password_hash, salt, is_admin) VALUES ('admin2', '!', '', TRUE) RETURNING id`
    )).rows[0].id;
    const res = await post(resetPassword, "/api/admin/reset-password", { userId: id, password: "newpass1" }, { cookie: adminCookie });
    expect(res.status).toBe(404);
  });
});

describe("middleware", () => {
  it("blocks cross-site POSTs and adds security headers", async () => {
    const evil = new Request(URL_BASE + "/api/user/login", { method: "POST", headers: { origin: "http://evil.test", host: "site.test" }, body: "{}" });
    const blocked = await onRequest({ request: evil } as any, (async () => new Response("no")) as any) as Response;
    expect(blocked.status).toBe(403);

    const ok = new Request(URL_BASE + "/api/x", { method: "POST", headers: { origin: URL_BASE, host: "site.test" }, body: "{}" });
    const res = await onRequest({ request: ok } as any, (async () => new Response("fine")) as any) as Response;
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it("writes admin actions to the audit log without leaking secrets", async () => {
    const adminCookie = cookieOf(await post(login, "/api/user/login", { username: "testadmin", password: "testadmin-pass" }));
    const pool = (await getPool()) as any;
    const id = (await pool.query(`SELECT id FROM users WHERE username = 'victim'`)).rows[0].id;
    const request = new Request(URL_BASE + "/api/admin/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", host: "site.test", cookie: adminCookie },
      body: JSON.stringify({ userId: id, password: "super-secret-pw" }),
    });
    const res = await onRequest({ request } as any, (async () => resetPassword({ request: request.clone() })) as any) as Response;
    expect(res.status).toBe(200);

    const log = JSON.stringify(await recentAudit());
    expect(log).toContain("/api/admin/reset-password");
    expect(log).toContain("testadmin");
    expect(log).not.toContain("super-secret-pw");
  });
});

describe("runner endpoint", () => {
  const call = (auth?: string) =>
    getTests({ request: new Request(URL_BASE + "/api/tasks/tests?taskId=1", { headers: auth ? { authorization: auth } : {} }) });
  it("refuses requests without the shared secret", async () => {
    expect((await call()).status).toBe(403);
    expect((await call("Bearer wrong")).status).toBe(403);
  });
});
