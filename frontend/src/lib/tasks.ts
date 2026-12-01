import { readFile } from "node:fs/promises";
import path from "node:path";
import { getPool } from "./db";
import { migrate } from "./migrate";
import { problems } from "../data/problems";

export interface Task {
  id: number;
  name: string;
  description: string;
  code_preview: string;
  points: number;
  type: "solve" | "fix";
  difficulty: string;
  created_at: Date;
}

export interface TaskTest {
  id: number;
  task_id: number;
  name: string;
  input: string;
  expected_output: string;
  is_hidden: boolean;
  data_file_name: string | null;
  data_file_content: string | null;
  created_at: Date;
}

const db = async () => (await getPool()) as any;

// Tasks and tests live in Postgres (tables `tasks`, `tests`; see migrate.ts).
// The first run imports the old JSON files (or the built-in problems) once.
let ready: Promise<void> | null = null;
export function initTasksTable(): Promise<void> {
  return (ready ??= (async () => {
    await migrate();
    const pool = await db();
    const done = await pool.query(`SELECT 1 FROM settings WHERE key = 'tasks_imported'`);
    if (done.rowCount) return;

    const read = async (file: string) => {
      try { return JSON.parse(await readFile(path.resolve(process.cwd(), "src/data", file), "utf8")); } catch { return null; }
    };
    const tasksJson = await read("tasks-store.json");
    const testsJson = await read("tests-store.json");
    const oldTasks: any[] = (Array.isArray(tasksJson) ? tasksJson : tasksJson?.tasks) ?? [];
    const oldTests: any[] = (Array.isArray(testsJson) ? testsJson : testsJson?.tests) ?? [];
    const seed = oldTasks.length
      ? oldTasks
      : problems.map((p) => ({ id: Number(p.id), name: p.title, description: p.description, code_preview: p.starterCode, points: p.points, type: p.type, difficulty: p.difficulty }));

    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      // guard against two instances importing at once
      await c.query("SELECT pg_advisory_xact_lock(727275)");
      if (!(await c.query(`SELECT 1 FROM settings WHERE key = 'tasks_imported'`)).rowCount) {
        // Leftovers from an older, abandoned DB-backed version would collide with the JSON ids.
        // The JSON files were the live data, so keep the old rows in *_legacy_backup tables and start clean.
        if ((await c.query(`SELECT 1 FROM tasks LIMIT 1`)).rowCount) {
          await c.query(`CREATE TABLE IF NOT EXISTS tasks_legacy_backup AS SELECT * FROM tasks`);
          await c.query(`CREATE TABLE IF NOT EXISTS tests_legacy_backup AS SELECT * FROM tests`);
          await c.query(`DELETE FROM tasks`);
        }
        for (const t of seed) {
          await c.query(
            `INSERT INTO tasks (id, name, description, code_preview, points, type, difficulty) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
            [t.id, t.name, t.description ?? "", t.code_preview ?? "", t.points ?? 50, t.type === "fix" ? "fix" : "solve", t.difficulty ?? "Easy"]
          );
        }
        for (const t of oldTests) {
          await c.query(
            `INSERT INTO tests (id, task_id, name, input, expected_output, is_hidden, data_file_name, data_file_content)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
            [t.id, t.task_id, t.name, t.input ?? "", t.expected_output ?? "", !!t.is_hidden, t.data_file_name ?? null, t.data_file_content ?? null]
          );
        }
        await c.query(`SELECT setval(pg_get_serial_sequence('tasks','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM tasks), 1))`);
        await c.query(`SELECT setval(pg_get_serial_sequence('tests','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM tests), 1))`);
        await c.query(`INSERT INTO settings (key, value) VALUES ('tasks_imported', now()::text)`);
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  })().catch((e) => { ready = null; throw e; }));
}

export async function getAllTasks(): Promise<Task[]> {
  return (await (await db()).query(`SELECT * FROM tasks ORDER BY id`)).rows;
}

export async function getTaskById(id: number): Promise<Task | null> {
  return (await (await db()).query(`SELECT * FROM tasks WHERE id = $1`, [id])).rows[0] ?? null;
}

export async function createTask(data: {
  name: string;
  description: string;
  code_preview: string;
  points: number;
  type: "solve" | "fix";
  difficulty: string;
}): Promise<Task> {
  const r = await (await db()).query(
    `INSERT INTO tasks (name, description, code_preview, points, type, difficulty) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [data.name, data.description, data.code_preview, data.points, data.type, data.difficulty]
  );
  return r.rows[0];
}

export async function updateTask(
  id: number,
  data: Partial<Pick<Task, "name" | "description" | "code_preview" | "points" | "type" | "difficulty">>
): Promise<Task | null> {
  const r = await (await db()).query(
    `UPDATE tasks SET
       name = COALESCE($2, name), description = COALESCE($3, description), code_preview = COALESCE($4, code_preview),
       points = COALESCE($5, points), type = COALESCE($6, type), difficulty = COALESCE($7, difficulty)
     WHERE id = $1 RETURNING *`,
    [id, data.name ?? null, data.description ?? null, data.code_preview ?? null, data.points ?? null, data.type ?? null, data.difficulty ?? null]
  );
  return r.rows[0] ?? null;
}

// Tests are removed with the task (ON DELETE CASCADE).
export async function deleteTask(id: number): Promise<boolean> {
  return ((await (await db()).query(`DELETE FROM tasks WHERE id = $1`, [id])).rowCount ?? 0) > 0;
}

export async function getTestsForTask(taskId: number): Promise<TaskTest[]> {
  return (await (await db()).query(`SELECT * FROM tests WHERE task_id = $1 ORDER BY id`, [taskId])).rows;
}

export async function createTest(data: {
  task_id: number;
  name: string;
  input: string;
  expected_output: string;
  is_hidden: boolean;
  data_file_name?: string | null;
  data_file_content?: string | null;
}): Promise<TaskTest> {
  const r = await (await db()).query(
    `INSERT INTO tests (task_id, name, input, expected_output, is_hidden, data_file_name, data_file_content)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [data.task_id, data.name, data.input, data.expected_output, data.is_hidden, data.data_file_name ?? null, data.data_file_content ?? null]
  );
  return r.rows[0];
}

export async function updateTest(
  id: number,
  data: Partial<Pick<TaskTest, "name" | "input" | "expected_output" | "is_hidden" | "data_file_name" | "data_file_content">>
): Promise<TaskTest | null> {
  // data_file_* may legitimately be set to null, so they are written as given when present.
  const has = (k: keyof typeof data) => k in data;
  const r = await (await db()).query(
    `UPDATE tests SET
       name = COALESCE($2, name), input = COALESCE($3, input), expected_output = COALESCE($4, expected_output),
       is_hidden = COALESCE($5, is_hidden),
       data_file_name = CASE WHEN $6 THEN $7 ELSE data_file_name END,
       data_file_content = CASE WHEN $8 THEN $9 ELSE data_file_content END
     WHERE id = $1 RETURNING *`,
    [id, data.name ?? null, data.input ?? null, data.expected_output ?? null, data.is_hidden ?? null,
     has("data_file_name"), data.data_file_name ?? null, has("data_file_content"), data.data_file_content ?? null]
  );
  return r.rows[0] ?? null;
}

export async function deleteTest(id: number): Promise<boolean> {
  return ((await (await db()).query(`DELETE FROM tests WHERE id = $1`, [id])).rowCount ?? 0) > 0;
}
