import crypto from "crypto";
import type { User } from "./users";
import { getUserById } from "./users";
 
import IORedis from "ioredis";

const REDIS_URL = process.env.REDIS_URL || import.meta.env.REDIS_URL;
if (!REDIS_URL) throw new Error("Missing REDIS_URL");

// Sessions live in Redis (key "sess:<id>", auto-expiring) so they survive web restarts.
// Redis runs with AOF persistence (see docker-compose.yml).
export const redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: 2 });

const SESSION_DURATION = 24 * 60 * 60 * 1000; // 24 hours
// Secure cookies need HTTPS. Set COOKIE_SECURE=false only for a plain-HTTP network (e.g. a LAN event).
const SECURE = (process.env.COOKIE_SECURE ?? (process.env.NODE_ENV === "production" ? "true" : "false")) !== "false" ? "; Secure" : "";
const COOKIE_NAME = "session_id";

export async function createSession(userId: number): Promise<string> {
  const sessionId = crypto.randomBytes(32).toString("hex");
  await redis
    .multi()
    .set(`sess:${sessionId}`, String(userId), "PX", SESSION_DURATION)
    .sadd(`usess:${userId}`, sessionId)
    .pexpire(`usess:${userId}`, SESSION_DURATION)
    .exec();
  return sessionId;
}

export async function getSessionUserId(sessionId: string): Promise<number | null> {
  const v = await redis.get(`sess:${sessionId}`);
  return v === null ? null : Number(v);
}

// Log a user out everywhere (password reset, account deletion).
export async function deleteUserSessions(userId: number): Promise<void> {
  const ids = await redis.smembers(`usess:${userId}`);
  await redis.del(`usess:${userId}`, ...ids.map((id) => `sess:${id}`));
}

export async function deleteSession(sessionId: string): Promise<void> {
  await redis.del(`sess:${sessionId}`);
}
 
// Parse session ID from cookie header
export function getSessionIdFromCookies(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
 
  const cookies = cookieHeader.split(";").map((c) => c.trim());
  for (const cookie of cookies) {
    const [name, value] = cookie.split("=");
    if (name === COOKIE_NAME) {
      return value;
    }
  }
  return null;
}
 
// Create session cookie header value
export function createSessionCookie(sessionId: string): string {
  return `${COOKIE_NAME}=${sessionId}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DURATION / 1000}${SECURE}`;
}
 
// Create cookie to clear session
export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}
 
// Get current user from request
export async function getCurrentUser(request: Request): Promise<User | null> {
  const cookieHeader = request.headers.get("cookie");
  const sessionId = getSessionIdFromCookies(cookieHeader);
 
  if (!sessionId) {
    return null;
  }
 
  const userId = await getSessionUserId(sessionId);
  if (userId === null) {
    return null;
  }
 
  return getUserById(userId);
}