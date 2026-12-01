import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPool } from "./db";
import { migrate } from "./migrate";

// Settings live in Postgres (table `settings`) so they are backed up with the rest of the data.
// The old settings-store.json is imported once, then ignored.
const LEGACY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "settings-store.json");

let ready: Promise<void> | null = null;
function init(): Promise<void> {
  return (ready ??= (async () => {
    const pool = (await getPool()) as any;
    await migrate();
    try {
      const old = JSON.parse(fs.readFileSync(LEGACY, "utf-8"));
      for (const k of ["competition_start", "competition_end"]) {
        if (old[k]) await pool.query(`INSERT INTO settings VALUES ($1, $2) ON CONFLICT DO NOTHING`, [k, old[k]]);
      }
    } catch {} // no legacy file: nothing to import
  })().catch((e) => { ready = null; throw e; }));
}

async function get(key: string): Promise<string | null> {
  await init();
  const pool = (await getPool()) as any;
  const r = await pool.query(`SELECT value FROM settings WHERE key = $1`, [key]);
  return r.rows[0]?.value ?? null;
}

async function set(key: string, value: string | null): Promise<void> {
  await init();
  const pool = (await getPool()) as any;
  if (value === null) await pool.query(`DELETE FROM settings WHERE key = $1`, [key]);
  else await pool.query(`INSERT INTO settings VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2`, [key, value]);
}

export const getCompetitionStart = () => get("competition_start");
export const setCompetitionStart = (d: string | null) => set("competition_start", d);
export const getCompetitionEnd = () => get("competition_end");
export const setCompetitionEnd = (d: string | null) => set("competition_end", d);

// "fixed": each task is worth its own points. "dynamic": every task starts equal and loses value as more players solve it.
export type ScoringMode = "fixed" | "dynamic";
export const getScoringMode = async (): Promise<ScoringMode> => ((await get("scoring_mode")) === "dynamic" ? "dynamic" : "fixed");
export const setScoringMode = (m: ScoringMode) => set("scoring_mode", m);

export async function hasCompetitionStarted(): Promise<boolean> {
  const start = await getCompetitionStart();
  return !start || Date.now() >= new Date(start).getTime();
}

export async function hasCompetitionEnded(): Promise<boolean> {
  const end = await getCompetitionEnd();
  return !!end && Date.now() >= new Date(end).getTime();
}
