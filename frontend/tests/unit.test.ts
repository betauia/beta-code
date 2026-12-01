import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { originOk, securityHeaders } from "../src/lib/security";
import { hashPassword, checkPassword } from "../src/lib/users";

const req = (method: string, headers: Record<string, string> = {}) =>
  new Request("http://site.test/api/x", { method, headers: { host: "site.test", ...headers } });

describe("CSRF origin check", () => {
  it("allows GET regardless of origin", () => expect(originOk(req("GET", { origin: "http://evil.test" }))).toBe(true));
  it("allows same-origin POST", () => expect(originOk(req("POST", { origin: "http://site.test" }))).toBe(true));
  it("blocks cross-origin POST", () => expect(originOk(req("POST", { origin: "http://evil.test" }))).toBe(false));
  it("blocks garbage origin", () => expect(originOk(req("POST", { origin: "not a url" }))).toBe(false));
  it("blocks cross-site fetch metadata without origin", () =>
    expect(originOk(req("POST", { "sec-fetch-site": "cross-site" }))).toBe(false));
  it("allows non-browser clients (no origin, no fetch metadata)", () => expect(originOk(req("POST"))).toBe(true));
});

describe("security headers", () => {
  it("always sets CSP and clickjacking protection", () => {
    const h = securityHeaders(false);
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Strict-Transport-Security"]).toBeUndefined();
  });
  it("adds HSTS in production", () => expect(securityHeaders(true)["Strict-Transport-Security"]).toBeDefined());
});

describe("password hashing", () => {
  it("accepts the right password and rejects a wrong one", () => {
    const row = { salt: "abc", password_hash: hashPassword("correct horse", "abc") };
    expect(row.password_hash.startsWith("scrypt$")).toBe(true);
    expect(checkPassword("correct horse", row)).toBe(true);
    expect(checkPassword("wrong", row)).toBe(false);
  });
  it("still verifies legacy sha256 hashes", () => {
    const legacy = crypto.createHash("sha256").update("oldpw" + "salt1").digest("hex");
    expect(checkPassword("oldpw", { salt: "salt1", password_hash: legacy })).toBe(true);
    expect(checkPassword("nope", { salt: "salt1", password_hash: legacy })).toBe(false);
  });
});
