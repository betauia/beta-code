import pg from "pg";
import IORedis from "ioredis";

// Fresh test database + empty Redis db 1 before the run; dropped afterwards.
export async function setup() {
  const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await c.connect();
  await c.query("DROP DATABASE IF EXISTS beta_code_test WITH (FORCE)");
  await c.query("CREATE DATABASE beta_code_test");
  await c.end();

  const r = new IORedis(process.env.REDIS_URL!);
  await r.flushdb();
  await r.quit();
}

export async function teardown() {
  const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await c.connect();
  await c.query("DROP DATABASE IF EXISTS beta_code_test WITH (FORCE)");
  await c.end();
}
