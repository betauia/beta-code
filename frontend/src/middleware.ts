import type { MiddlewareHandler } from "astro";
import { originOk, securityHeaders } from "./lib/security";
import { alertAdmin, logError } from "./lib/log";
import { getCurrentUser } from "./lib/session";
import { audit } from "./lib/audit";

const g = globalThis as { __betaProcHandlers?: boolean };
if (!g.__betaProcHandlers) {
  g.__betaProcHandlers = true;
  process.on("unhandledRejection", (e) => logError("unhandledRejection", e));
  process.on("uncaughtException", (e) => logError("uncaughtException", e));
}

const PROD = import.meta.env.PROD;
// Only these body fields are written to the audit log (never passwords, code or test data).
const AUDIT_FIELDS = ["userId", "id", "task_id", "problemId", "action", "name", "points", "competition_start", "competition_end", "scoring_mode"];

export const onRequest: MiddlewareHandler = async ({ request }, next) => {
  if (!originOk(request)) {
    return new Response(JSON.stringify({ error: "Cross-site request blocked" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { pathname } = new URL(request.url);
  const auditCopy = pathname.startsWith("/api/admin/") && request.method !== "GET" ? request.clone() : null;

  let res: Response;
  try {
    res = await next();
  } catch (e) {
    logError(`${request.method} ${pathname}`, e);
    throw e;
  }
  if (res.status >= 500) alertAdmin(`[beta-code] ${res.status} on ${request.method} ${pathname}`, `5xx ${pathname}`);

  if (auditCopy && res.status < 400) {
    const body = (await auditCopy.json().catch(() => ({}))) ?? {};
    const detail = Object.fromEntries(AUDIT_FIELDS.filter((k) => k in body).map((k) => [k, body[k]]));
    await audit(await getCurrentUser(request), `${request.method} ${pathname}`, detail);
  }

  const headers = securityHeaders(PROD);
  // HSTS only makes sense over HTTPS (COOKIE_SECURE=false means a plain-HTTP deployment)
  if (process.env.COOKIE_SECURE === "false") delete headers["Strict-Transport-Security"];
  try {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  } catch {
    res = new Response(res.body, res); // immutable headers (e.g. redirects)
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  }
  return res;
};
