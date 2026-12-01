// Structured error log + optional webhook alert (Slack/Discord/ntfy-style: set ALERT_WEBHOOK_URL).
const lastSent = new Map<string, number>();

export function alertAdmin(text: string, key = text) {
  const url = process.env.ALERT_WEBHOOK_URL || import.meta.env?.ALERT_WEBHOOK_URL;
  if (!url) return;
  const now = Date.now();
  if (now - (lastSent.get(key) ?? 0) < 60_000) return; // max 1 alert per key per minute
  lastSent.set(key, now);
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, content: text }), // `text`: Slack, `content`: Discord
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

export function logError(scope: string, err: unknown) {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  console.error(JSON.stringify({ level: "error", scope, msg, at: new Date().toISOString() }));
  alertAdmin(`[beta-code] ${scope}: ${msg.slice(0, 500)}`, scope);
}
