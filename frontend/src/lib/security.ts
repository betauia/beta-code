// CSRF check, security headers and a small Redis rate limiter.

// Cross-site requests from a browser always carry an Origin (or Sec-Fetch-Site) header.
// Non-browser clients send neither and can't ride a victim's cookies, so they pass.
export function originOk(request: Request): boolean {
  const m = request.method;
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return true;
  const origin = request.headers.get("origin");
  if (origin) {
    const hosts = [request.headers.get("host"), request.headers.get("x-forwarded-host"), new URL(request.url).host];
    try {
      return hosts.includes(new URL(origin).host);
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

export function securityHeaders(prod: boolean): Record<string, string> {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'", // ponytail: Astro pages use inline scripts; switch to nonces if that changes
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'" + (prod ? "" : " ws: wss:"), // dev server HMR
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
  return {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    ...(prod ? { "Strict-Transport-Security": "max-age=15552000" } : {}),
  };
}

// Fixed-window limiter. Returns true while under `limit` hits per `windowSec`.
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const { redis } = await import("./session");
  const k = `rl:${key}`;
  const res = await redis.multi().incr(k).expire(k, windowSec, "NX").exec();
  return Number(res?.[0]?.[1]) <= limit;
}

export const tooMany = () =>
  new Response(JSON.stringify({ error: "Too many requests, slow down" }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": "60" },
  });
