import { getCurrentUser } from "./session";

// Shared bits for the API routes.

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

// The logged-in admin, or null for anyone else (callers answer 403).
export async function requireAdmin(request: Request) {
  const user = await getCurrentUser(request);
  return user?.is_admin ? user : null;
}
