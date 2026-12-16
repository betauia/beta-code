import { defineConfig } from "vitest/config";
import fs from "node:fs";

// Tests run against a throwaway database (beta_code_test) and Redis db 1,
// derived from the real DATABASE_URL / REDIS_URL in the root .env. Real data is never touched.
function envFile(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?([^"]*)"?\s*$/);
      if (m) out[m[1]] = m[2];
    }
  } catch {}
  return out;
}

const e = envFile();
const adminUrl = e.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/beta_code";

// Set on process.env too: globalSetup runs in the main process, which `test.env` doesn't reach.
const testEnv: Record<string, string> = {
    ADMIN_DATABASE_URL: adminUrl.replace(/\/[^/]+$/, "/postgres"),
    DATABASE_URL: adminUrl.replace(/\/[^/]+$/, "/beta_code_test"),
    REDIS_URL: (e.REDIS_URL ?? "redis://127.0.0.1:6379").replace(/\/\d*$/, "") + "/1",
    ADMIN_USERNAME: "testadmin",
    ADMIN_PASSWORD: "testadmin-pass",
    RUNNER_SECRET: "test-runner-secret",
  };
Object.assign(process.env, testEnv);

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["./tests/globalSetup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
    env: testEnv,
  },
});
