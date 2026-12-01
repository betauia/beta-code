import { describe, it, expect, afterAll } from "vitest";
import { POST as signup } from "../src/pages/api/user/signup";
import { getPool } from "../src/lib/db";
import { redis } from "../src/lib/session";

afterAll(async () => {
  await ((await getPool()) as any).end();
  await redis.quit();
});

describe("a burst of first requests", () => {
  it("lets many players sign up at the same instant (no id collisions, no false 'username taken')", async () => {
    // Fresh module state: the very first calls all race through the one-time setup.
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        signup({
          request: new Request("http://site.test/api/user/signup", {
            method: "POST",
            headers: { "content-type": "application/json", host: "site.test" },
            body: JSON.stringify({ username: `burst${i}`, password: "secret1" }),
          }),
          clientAddress: `10.9.0.${i + 1}`,
        } as any)
      )
    );
    expect(results.map((r: Response) => r.status)).toEqual(Array(30).fill(201));
  });
});
