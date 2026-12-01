export const prerender = false;
 
import { verifyUser, initUsersTable } from "../../../lib/users";
import { audit } from "../../../lib/audit";
import { logError } from "../../../lib/log";
import { createSession, createSessionCookie, redis } from "../../../lib/session";
 
const MAX_FAILS = 5, LOCK_SECONDS = 15 * 60;
// Per-username cap across ALL IPs: the per-IP key above can be dodged by rotating addresses
// (Astro trusts X-Forwarded-For). Higher on purpose so one attacker can't easily lock a player out.
const MAX_FAILS_PER_USER = 20;

export async function POST({ request, clientAddress }: { request: Request; clientAddress?: string }) {
  try {
    // Ensure table exists
    await initUsersTable();
 
    const body = await request.json().catch(() => ({}));
    const username = String(body?.username ?? "").trim();
    const password = String(body?.password ?? "");
 
    // Validate input
    if (!username || !password) {
      return new Response(
        JSON.stringify({ error: "Username and password are required" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
 
    if (username.length > 50 || password.length > 128) {
      return new Response(JSON.stringify({ error: "Invalid username or password" }), { status: 401, headers: { "Content-Type": "application/json" } });
    }

    const key = `fail:${clientAddress ?? ""}|${username.toLowerCase()}`;
    const userKey = `fail:user:${username.toLowerCase()}`;
    if (Number(await redis.get(key)) >= MAX_FAILS || Number(await redis.get(userKey)) >= MAX_FAILS_PER_USER) {
      return new Response(JSON.stringify({ error: "Too many attempts, try again later" }), { status: 429, headers: { "Content-Type": "application/json" } });
    }

    // Verify credentials
    const user = await verifyUser(username, password);
 
    if (!user) {
      for (const k of [key, userKey]) if ((await redis.incr(k)) === 1) await redis.expire(k, LOCK_SECONDS);
      return new Response(
        JSON.stringify({ error: "Invalid username or password" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
 
    await redis.del(key);

    if (user.is_admin) await audit(user, "admin login");

    // Create session
    const sessionId = await createSession(user.id);
    const cookie = createSessionCookie(sessionId);
 
    return new Response(
      JSON.stringify({
        success: true,
        user: {
          id: user.id,
          username: user.username,
          completed_tasks: user.completed_tasks,
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": cookie,
        },
      }
    );
  } catch (err) {
    logError("login", err);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}