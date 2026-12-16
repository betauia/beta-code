import { Worker } from "bullmq";
import IORedis from "ioredis";
import { availableParallelism } from "node:os";
import { runSandbox } from "./sandbox.js";
import { mkdtemp, mkdir, writeFile, rm, realpath, open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

const REDIS_URL = process.env.REDIS_URL;
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:4321";
const RUNNER_SECRET = process.env.RUNNER_SECRET || "";

// Docker needs an absolute path for the bind mount, so resolve a relative JOBS_BASE (e.g. "./runner/jobs").
const JOBS_BASE = resolve(process.env.JOBS_BASE || join(__dirname, "jobs"));

// Each job is compile-heavy (up to 1 CPU), so more parallel jobs than CPU cores just makes every job slower.
// Default: one less than the number of cores. See DEPLOYMENT.md ("Sizing") for measured numbers.
const CONCURRENCY = Number(process.env.CONCURRENCY || Math.max(1, availableParallelism() - 1));

// Text sent back to the player (output, errors, input) is cut to this size: results are kept in Redis.
const MAX_SHOWN = 64 * 1024;
// Output files are capped at 20 MB inside the sandbox (run.sh); never read more than that.
const MAX_OUTPUT = 21 * 1024 * 1024;

if (!REDIS_URL) throw new Error("Missing REDIS_URL");

async function getTestsFromAPI(taskId) {
  const url = `${FRONTEND_URL}/api/tasks/tests?taskId=${taskId}`;
  const headers = RUNNER_SECRET ? { Authorization: `Bearer ${RUNNER_SECRET}` } : {};
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Failed to fetch tests for task ${taskId}: ${res.status} ${text}`);
  }
  const tests = await res.json();
  if (!Array.isArray(tests)) throw new Error("Expected an array of tests");
  return tests.map((t) => ({
    name: t.name,
    input: t.input ?? "",
    expected: t.expected_output ?? "",
    hidden: t.is_hidden ?? false,
    data_file_name: t.data_file_name ?? null,
    data_file_content: t.data_file_content ?? null,
  }));
}

function sanitizeTestName(name) {
  return String(name ?? "test")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "test";
}

function prepareTests(rawTests) {
  const used = new Set();
  return rawTests.map((test, index) => {
    const base = sanitizeTestName(test.name || `test-${index + 1}`);
    let safeName = base;
    let suffix = 2;
    while (used.has(safeName)) safeName = `${base}_${suffix++}`;
    used.add(safeName);
    return { ...test, safeName, originalName: test.name };
  });
}

const norm = (s) => String(s ?? "").replace(/\r\n/g, "\n").trimEnd();
const shown = (s) => (s == null || s.length <= MAX_SHOWN ? s : s.slice(0, MAX_SHOWN) + "\n… (cut: too long to show)");

// The submission can write anything into the job folder, including symlinks to files outside it.
// The container has exited when this runs, so nothing can change between the check and the read.
// Only a regular file whose real path is exactly where we expect it is read; anything else reads as "".
async function readJobFile(jobDir, rel, max = MAX_OUTPUT) {
  const p = join(jobDir, rel);
  try {
    if ((await realpath(p)) !== p) return "";
    const fh = await open(p, "r");
    try {
      if (!(await fh.stat()).isFile()) return "";
      const buf = Buffer.alloc(Math.min(max, (await fh.stat()).size));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      await fh.close();
    }
  } catch {
    return "";
  }
}

// (Re)creates the per-test files for one sandbox run. Removing first also removes anything the
// previous run left there (rm deletes a symlink, never what it points to).
async function writeTests(jobDir, tests) {
  for (const d of ["tests", "testdata", "outs", "results.json", "run_stderr.txt"]) {
    await rm(join(jobDir, d), { recursive: true, force: true });
  }
  await mkdir(join(jobDir, "tests"));
  await mkdir(join(jobDir, "outs"));
  for (const t of tests) {
    await writeFile(join(jobDir, "tests", `${t.safeName}.in`), t.input ?? "", "utf8");
    if (t.data_file_name && t.data_file_content) {
      const testDataDir = join(jobDir, "testdata", t.safeName);
      await mkdir(testDataDir, { recursive: true });
      await writeFile(join(testDataDir, basename(t.data_file_name)), t.data_file_content, "utf8");
    }
  }
}

// One sandbox run over `tests`. Returns { fail } with the final result, or { perTest } when all passed.
// Compile: 20 s max in run.sh; each test: 2 s max. The container gets that plus some slack.
async function runPhase(jobDir, tests, { compile }) {
  await writeTests(jobDir, tests);
  await runSandbox(jobDir, (compile ? 30_000 : 10_000) + 3_000 * tests.length, compile ? [] : ["--run-only"]);

  let results;
  try {
    results = JSON.parse(await readJobFile(jobDir, "results.json", 1024 * 1024));
  } catch {
    throw new Error("Sandbox produced no readable results");
  }

  if (results.verdict === "CE") {
    if (!compile) throw new Error("Program missing in run-only phase");
    return { fail: { verdict: "Compile Error", error: shown(await readJobFile(jobDir, "compile_stderr.txt", MAX_SHOWN)) } };
  }

  const execFail = (results.tests || []).find((t) => t.status && t.status !== "OK");
  if (execFail) {
    const def = tests.find((t) => t.safeName === execFail.name);
    const hidden = !def || def.hidden;
    return {
      fail: {
        verdict: execFail.status === "TLE" ? "Time Limit Exceeded" : "Runtime Error",
        failedTest: hidden ? "hidden" : def.originalName ?? def.safeName,
        error: hidden ? undefined : shown(await readJobFile(jobDir, "run_stderr.txt", MAX_SHOWN)),
        input: hidden ? undefined : shown(def.input),
      },
    };
  }

  const perTest = [];
  for (const t of tests) {
    const got = await readJobFile(jobDir, join("outs", `${t.safeName}.out`));
    const ok = norm(got) === norm(t.expected);
    perTest.push({
      name: t.hidden ? "hidden" : t.originalName ?? t.safeName,
      status: ok ? "OK" : "WA",
      output: t.hidden ? undefined : shown(got),
      expected: t.hidden ? undefined : shown(t.expected),
      input: t.hidden ? undefined : shown(t.input),
    });
    if (!ok) return { fail: { verdict: "Wrong Answer", tests: perTest } };
  }
  return { perTest };
}

const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });

await mkdir(JOBS_BASE, { recursive: true });

new Worker(
  "submissions",
  async (job) => {
    const { problemId, code } = job.data ?? {};
    if (!problemId || !code) throw new Error("Missing problemId/code");

    const tests = prepareTests(await getTestsFromAPI(Number(problemId)));
    if (tests.length === 0) {
      return { verdict: "No Tests", error: "No tests have been added to this task yet." };
    }

    // realpath: readJobFile compares real paths, so the job folder's own path must be a real one too.
    const jobDir = await realpath(await mkdtemp(join(JOBS_BASE, "job-")));
    try {
      await writeFile(join(jobDir, "main.cpp"), String(code), "utf8");

      // Hidden inputs must never be readable while anything the player can see is produced.
      // Run 1 compiles and runs only the visible tests; hidden inputs are written after it has exited,
      // and nothing from run 2 is shown to the player.
      const visible = tests.filter((t) => !t.hidden);
      const hidden = tests.filter((t) => t.hidden);

      const first = await runPhase(jobDir, visible, { compile: true });
      if (first.fail) return first.fail;
      let perTest = first.perTest;

      if (hidden.length) {
        const second = await runPhase(jobDir, hidden, { compile: false });
        if (second.fail) return second.fail.tests ? { ...second.fail, tests: [...perTest, ...second.fail.tests] } : second.fail;
        perTest = [...perTest, ...second.perTest];
      }
      return { verdict: "Accepted", tests: perTest };
    } finally {
      await rm(jobDir, { recursive: true, force: true }).catch(() => {});
    }
  },
  { connection, concurrency: CONCURRENCY }
);

console.log(`Runner online (concurrency=${CONCURRENCY})`);
console.log(`Runner fetches tests from: ${FRONTEND_URL}`);
