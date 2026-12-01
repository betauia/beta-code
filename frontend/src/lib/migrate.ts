import { getPool } from "./db";

// Append-only list. Never edit an applied entry; add a new one.
// Each runs once, in a transaction, under an advisory lock (safe with several instances).
const MIGRATIONS: [string, string][] = [
  ["001_users", `
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(50) UNIQUE NOT NULL,
      password_hash VARCHAR(200) NOT NULL,
      salt VARCHAR(32) NOT NULL,
      completed_tasks TEXT[] DEFAULT '{}',
      is_admin BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN DEFAULT FALSE;
    ALTER TABLE users ALTER COLUMN password_hash TYPE VARCHAR(200);`],
  ["002_user_code_saves", `
    CREATE TABLE IF NOT EXISTS user_code_saves (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      problem_id VARCHAR(50) NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, problem_id)
    );`],
  ["003_task_completions", `
    CREATE TABLE IF NOT EXISTS task_completions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_id VARCHAR(50) NOT NULL,
      completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, task_id)
    );`],
  ["004_settings", `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);`],
  ["005_audit_log", `
    CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY,
      at TIMESTAMPTZ DEFAULT now(),
      actor_id INTEGER,
      actor TEXT,
      action TEXT NOT NULL,
      detail TEXT
    );`],
  ["006_submissions", `
    CREATE TABLE IF NOT EXISTS submissions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      problem_id TEXT NOT NULL,
      job_id TEXT UNIQUE,
      code TEXT NOT NULL,
      verdict TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      finished_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS submissions_user_idx ON submissions (user_id, problem_id);
    CREATE INDEX IF NOT EXISTS submissions_created_idx ON submissions (created_at DESC);`],
  ["007_tasks_and_tests", `
    CREATE TABLE IF NOT EXISTS tasks (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      code_preview TEXT NOT NULL DEFAULT '',
      points INTEGER NOT NULL DEFAULT 50,
      type TEXT NOT NULL DEFAULT 'solve',
      difficulty TEXT NOT NULL DEFAULT 'Easy',
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS tests (
      id SERIAL PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      input TEXT NOT NULL DEFAULT '',
      expected_output TEXT NOT NULL DEFAULT '',
      is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
      data_file_name TEXT,
      data_file_content TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS tests_task_idx ON tests (task_id);`],
];

let ready: Promise<void> | null = null;

export function migrate(): Promise<void> {
  return (ready ??= run().catch((e) => { ready = null; throw e; }));
}

async function run() {
  const pool = (await getPool()) as any;
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(727274)");
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMP DEFAULT now())");
    const done = new Set((await c.query("SELECT id FROM schema_migrations")).rows.map((r: any) => r.id));
    for (const [id, sql] of MIGRATIONS) {
      if (done.has(id)) continue;
      await c.query("BEGIN");
      try {
        await c.query(sql);
        await c.query("INSERT INTO schema_migrations (id) VALUES ($1)", [id]);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      }
    }
  } finally {
    await c.query("SELECT pg_advisory_unlock(727274)").catch(() => {});
    c.release();
  }
}
