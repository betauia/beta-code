export const prerender = false;
 
import { createUser, initUsersTable } from "../../../lib/users";
import { rateLimit, tooMany } from "../../../lib/security";
import { logError } from "../../../lib/log";
import { createSession, createSessionCookie } from "../../../lib/session";
 
const LIMIT_PER_IP = Number(process.env.SIGNUP_LIMIT_PER_IP) || 10;
const LIMIT_TOTAL = Number(process.env.SIGNUP_LIMIT_TOTAL) || 300;

export async function POST({ request, clientAddress }: { request: Request; clientAddress?: string }) {
  try {
    // 10 signups per hour per IP (behind a proxy, make sure clientAddress is the real client)
    // plus a global cap, since a spoofed X-Forwarded-For defeats the per-IP one
    // (many players behind one shared address, e.g. a school network's NAT, count as one IP: raise SIGNUP_LIMIT_PER_IP)
    if (!(await rateLimit(`signup:${clientAddress ?? ""}`, LIMIT_PER_IP, 3600)) || !(await rateLimit("signup:all", LIMIT_TOTAL, 3600))) return tooMany();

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
 
    if (username.length < 3 || username.length > 50) {
      return new Response(
        JSON.stringify({ error: "Username must be between 3 and 50 characters" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    
    if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
      return new Response(
        JSON.stringify({ error: "Username can only contain letters, numbers, underscores, and hyphens" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    
    if (password.length > 128) {
      return new Response(JSON.stringify({ error: "Password too long" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    if (password.length < 6) {
      return new Response(
        JSON.stringify({ error: "Password must be at least 6 characters" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
 
    // Create the user
    const user = await createUser(username, password);
 
    if (!user) {
      return new Response(
        JSON.stringify({ error: "Username already taken" }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }
 
    // Create session and auto-login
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
        status: 201,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": cookie,
        },
      }
    );
  } catch (err) {
    logError("signup", err);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}