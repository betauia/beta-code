import { getPool } from "./db";
import crypto from "crypto";
 
export interface User {
  id: number;
  username: string;
  completed_tasks: string[]; // Array of problem IDs
  is_admin: boolean;
  created_at: Date;
}
 
import { migrate } from "./migrate";

// Ensure schema (see migrate.ts) and sync the admin account from env.
export async function initUsersTable() {
  await migrate();
  await syncAdmin((await getPool()) as any);
}

// scrypt, stored as "scrypt$<hex hash>" (salt in its own column).
// Legacy rows hold a bare sha256 hex and are upgraded on next successful login.
export const hashPassword = (pw: string, salt: string) =>
  "scrypt$" + crypto.scryptSync(pw, salt, 64).toString("hex");

export function checkPassword(pw: string, row: { password_hash: string; salt: string }): boolean {
  const legacy = !row.password_hash.startsWith("scrypt$");
  const got = legacy
    ? crypto.createHash("sha256").update(pw + row.salt).digest("hex")
    : hashPassword(pw, row.salt);
  const a = Buffer.from(got), b = Buffer.from(row.password_hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Admin account comes from ADMIN_USERNAME / ADMIN_PASSWORD env vars (never from source).
// No env vars -> no admin is created, and the old default 'admin123' account is disabled.
// One shared promise: concurrent first requests must all wait for the same sync. (Several syncs racing
// could reset the id sequence backwards under signups that were already inserting rows.)
let adminSync: Promise<void> | null = null;
function syncAdmin(pool: any): Promise<void> {
  return (adminSync ??= doSyncAdmin(pool).catch((e) => { adminSync = null; throw e; }));
}
async function doSyncAdmin(pool: any) {
  const name = process.env.ADMIN_USERNAME || import.meta.env.ADMIN_USERNAME;
  const pass = process.env.ADMIN_PASSWORD || import.meta.env.ADMIN_PASSWORD;
  if (!name || !pass) {
    console.warn("ADMIN_USERNAME/ADMIN_PASSWORD not set: admin login disabled");
    await pool.query(`UPDATE users SET password_hash = '!', salt = '' WHERE is_admin = TRUE`);
  } else {
    const salt = crypto.randomBytes(16).toString("hex");
    const vals = [name, hashPassword(pass, salt), salt];
    // Update the existing admin row (whatever its id/username), else create one.
    const upd = await pool.query(
      `UPDATE users SET username = $1, password_hash = $2, salt = $3
       WHERE id = (SELECT id FROM users WHERE is_admin ORDER BY id LIMIT 1)`,
      vals
    );
    if (upd.rowCount === 0) {
      await pool.query(
        `INSERT INTO users (id, username, password_hash, salt, is_admin)
         VALUES (0, $1, $2, $3, TRUE)
         ON CONFLICT (username) DO UPDATE SET password_hash = $2, salt = $3, is_admin = TRUE`,
        vals
      );
    }
  }
  await pool.query(`
    SELECT setval(
      pg_get_serial_sequence('users','id'),
      GREATEST((SELECT COALESCE(MAX(id), 0) FROM users) + 1, 1),
      false
    )
  `);
}

// task_completions is the one record of solves; a user's completed_tasks is read from it.
const SOLVED = `ARRAY(SELECT tc.task_id FROM task_completions tc WHERE tc.user_id = users.id ORDER BY tc.completed_at, tc.id) AS completed_tasks`;

function rowToUser(row: any): User {
  return {
    id: row.id,
    username: row.username,
    completed_tasks: row.completed_tasks || [],
    is_admin: row.is_admin || false,
    created_at: row.created_at,
  };
}
 
// Create a new user
export async function createUser(username: string, password: string): Promise<User | null> {
  const pool = await getPool() as any;
  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPassword(password, salt);
 
  try {
    const result = await pool.query(
      `INSERT INTO users (username, password_hash, salt)
       VALUES ($1, $2, $3)
       RETURNING id, username, '{}'::text[] AS completed_tasks, is_admin, created_at`,
      [username, passwordHash, salt]
    );
    return rowToUser(result.rows[0]);
  } catch (err: unknown) {
    // Username already exists
    // only a duplicate username means "taken"; any other unique violation is a real error
    if ((err as { code?: string; constraint?: string }).code === "23505" && (err as { constraint?: string }).constraint === "users_username_key") {
      return null;
    }
    throw err;
  }
}
 
// Verify user credentials and return user if valid
export async function verifyUser(username: string, password: string): Promise<User | null> {
  const pool = await getPool() as any;
  const result = await pool.query(
     `SELECT id, username, password_hash, salt, ${SOLVED}, is_admin, created_at
     FROM users WHERE username = $1`,
    [username]
  );
 
  if (result.rows.length === 0) {
    return null;
  }
 
  const row = result.rows[0];
  if (!checkPassword(password, row)) {
    return null;
  }
  if (!row.password_hash.startsWith("scrypt$")) {
    const salt = crypto.randomBytes(16).toString("hex");
    await pool.query(`UPDATE users SET password_hash = $1, salt = $2 WHERE id = $3`, [hashPassword(password, salt), salt, row.id]);
  }
 
  return rowToUser(row);
}
 
// Get user by ID
export async function getUserById(id: number): Promise<User | null> {
  const pool = await getPool() as any;
  const result = await pool.query(
    `SELECT id, username, ${SOLVED}, is_admin, created_at
     FROM users WHERE id = $1`,
    [id]
  );
 
  if (result.rows.length === 0) {
    return null;
  }
 
  return rowToUser(result.rows[0]);
}
 
// Add a completed task to user's list (if not already completed)
export async function addCompletedTask(userId: number, problemId: string): Promise<boolean> {
  const pool = await getPool() as any;
  const result = await pool.query(
    `INSERT INTO task_completions (user_id, task_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [userId, problemId]
  );
  return (result.rowCount ?? 0) > 0;
}
 
// Get all users for leaderboard
export async function getAllUsers(): Promise<User[]> {
  const pool = await getPool() as any;
  const result = await pool.query(
    `SELECT id, username, ${SOLVED}, is_admin, created_at
     FROM users
     ORDER BY id`
  );

  return result.rows.map((row: any) => rowToUser(row));
}

// Delete a user by ID (admin only)
export async function deleteUser(userId: number): Promise<boolean> {
  const pool = await getPool() as any;
  const result = await pool.query(
    `DELETE FROM users WHERE id = $1`,
    [userId]
  );
  return result.rowCount !== null && result.rowCount > 0;
}
 
// Remove a specific completed task from a user (admin only)
export async function removeCompletedTask(userId: number, problemId: string): Promise<boolean> {
  const pool = await getPool() as any;
  const result = await pool.query(
    `DELETE FROM task_completions WHERE user_id = $1 AND task_id = $2`,
    [userId, problemId]
  );
  return (result.rowCount ?? 0) > 0;
}


 
// Get all task completions for the graph (ordered by time)
export async function getAllCompletions(): Promise<{ user_id: number; username: string; task_id: string; completed_at: string }[]> {
  const pool = await getPool() as any;
  const result = await pool.query(`
    SELECT tc.user_id, u.username, tc.task_id, tc.completed_at
    FROM task_completions tc
    JOIN users u ON u.id = tc.user_id
    WHERE u.is_admin = FALSE
    ORDER BY tc.completed_at ASC
  `);
  return result.rows;
}
 
// Save a player's code for a specific problem (upsert)
export async function saveUserCode(userId: number, problemId: string, code: string): Promise<void> {
  const pool = await getPool() as any;
  await pool.query(
    `INSERT INTO user_code_saves (user_id, problem_id, code, updated_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id, problem_id)
     DO UPDATE SET code = $3, updated_at = CURRENT_TIMESTAMP`,
    [userId, problemId, code]
  );
}

// Time a player has had a task page open and visible. The page pings every 15 s while visible.
// Each ping adds the time since the previous one, capped at 20 s, so pinging faster or from
// several tabs can never add more than real time. start=true (page opened or tab came back)
// only resets the clock, so time spent away is not counted.
export async function trackTaskTime(userId: number, problemId: string, start: boolean): Promise<void> {
  await migrate();
  await ((await getPool()) as any).query(
    `INSERT INTO task_time (user_id, problem_id) VALUES ($1, $2)
     ON CONFLICT (user_id, problem_id) DO UPDATE SET
       active_seconds = task_time.active_seconds
         + CASE WHEN $3 THEN 0 ELSE LEAST(EXTRACT(EPOCH FROM now() - task_time.last_seen), 20)::int END,
       last_seen = now()`,
    [userId, problemId, start]
  );
}

// Load a player's saved code for a specific problem
export async function loadUserCode(userId: number, problemId: string): Promise<string | null> {
  const pool = await getPool() as any;
  const result = await pool.query(
    `SELECT code FROM user_code_saves WHERE user_id = $1 AND problem_id = $2`,
    [userId, problemId]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return result.rows[0].code;
}

// Admin password reset. Admin accounts are env-controlled, so they are excluded.
export async function setPassword(userId: number, password: string): Promise<boolean> {
  const pool = await getPool() as any;
  const salt = crypto.randomBytes(16).toString("hex");
  const r = await pool.query(
    `UPDATE users SET password_hash = $1, salt = $2 WHERE id = $3 AND is_admin = FALSE`,
    [hashPassword(password, salt), salt, userId]
  );
  return (r.rowCount ?? 0) > 0;
}
