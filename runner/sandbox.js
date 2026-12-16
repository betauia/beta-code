// How a submission is run: ONE place that defines the sandbox's Docker flags, used by the worker and by
// sandbox-check.js, so the check always tests exactly what production runs.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

const execFileAsync = promisify(execFile);

// uid:gid the submission runs as. It must be able to write the job directory (owned by the worker).
export const SANDBOX_USER = process.env.SANDBOX_USER || `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;

export function dockerArgs(name, mountDir) {
  return [
    "run", "--rm",
    "--name", name,
    "--network", "none",              // no network at all
    "--cpus", "1.0",
    "--memory", "256m",
    "--memory-swap", "256m",          // no swap
    "--pids-limit", "64",             // fork bombs
    "--ulimit", "nofile=64:64",
    "--ulimit", "core=0",
    "--ulimit", "cpu=20:20",          // hard CPU-seconds cap on top of the wall-clock timeouts
    "--read-only",                    // only /sandbox (the job dir) and /tmp are writable
    "--security-opt", "no-new-privileges",
    "--cap-drop", "ALL",
    "--user", SANDBOX_USER,
    "-v", `${mountDir}:/sandbox:rw`,
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
    "cpp-sandbox:latest",
  ];
}

// Runs the sandbox on a prepared job directory. On timeout the container is killed too
// (killing only the docker CLI would leave it running).
export async function runSandbox(mountDir, timeoutMs = 30000, args = []) {
  const name = `sandbox-${randomUUID()}`;
  try {
    await execFileAsync("docker", [...dockerArgs(name, mountDir), ...args], { timeout: timeoutMs });
  } catch (err) {
    await execFileAsync("docker", ["kill", name]).catch(() => {});
    throw err;
  }
}
