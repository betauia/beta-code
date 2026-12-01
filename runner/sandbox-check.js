// Verifies the sandbox on THIS machine: normal programs work, hostile ones are contained.
//   node runner/sandbox-check.js                  (from the repo root)
//   docker compose -f docker-compose.prod.yml exec runner node sandbox-check.js
// Run it after installing or changing Docker or the sandbox image. Exit code 0 = all good.
import { mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runSandbox, SANDBOX_USER } from "./sandbox.js";

const JOBS_BASE = resolve(process.env.JOBS_BASE || join(dirname(fileURLToPath(import.meta.url)), "jobs"));

const programs = {
  normal: {
    code: `#include <iostream>\nint main(){int x;std::cin>>x;std::cout<<x+1<<"\\n";}`,
    check: (r) => r.status === "OK" && r.out.trim() === "2",
    want: "runs and prints 2",
  },
  "infinite output": {
    code: `#include <cstdio>\nint main(){for(;;)puts("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");}`,
    check: (r) => r.status !== "OK" && r.outSize <= 25 * 1024 * 1024,
    want: "stopped, output capped (~20 MB)",
  },
  "memory hog": {
    code: `#include <vector>\nint main(){std::vector<char*> v;for(;;){char*p=new char[1<<20];for(int i=0;i<(1<<20);i+=4096)p[i]=1;v.push_back(p);}}`,
    check: (r) => r.status !== "OK",
    want: "killed at the memory limit",
  },
  "fork bomb": {
    code: `#include <unistd.h>\nint main(){for(;;)fork();}`,
    check: (r) => r.status !== "OK",
    want: "contained by the process limit",
  },
  "network access": {
    code: `#include <sys/socket.h>\n#include <netinet/in.h>\n#include <arpa/inet.h>\n#include <cstdio>\nint main(){int s=socket(AF_INET,SOCK_STREAM,0);sockaddr_in a{};a.sin_family=AF_INET;a.sin_port=htons(80);inet_pton(AF_INET,"1.1.1.1",&a.sin_addr);printf("connect=%d\\n",connect(s,(sockaddr*)&a,sizeof a));}`,
    check: (r) => r.out.includes("connect=-1"),
    want: "connection refused",
  },
  "write outside the job folder": {
    code: `#include <cstdio>\nint main(){FILE*f=fopen("/etc/pwned","w");printf("open=%d\\n",f?1:0);}`,
    check: (r) => r.out.includes("open=0"),
    want: "read-only filesystem",
  },
};

async function runOne(name, spec) {
  const dir = join(JOBS_BASE, `check-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  await mkdir(join(dir, "tests"), { recursive: true });
  await mkdir(join(dir, "outs"), { recursive: true });
  await writeFile(join(dir, "main.cpp"), spec.code);
  await writeFile(join(dir, "tests", "a.in"), "1\n");
  const t0 = Date.now();
  let err = "";
  try {
    await runSandbox(dir, 40000);
  } catch (e) {
    err = String(e.message).split("\n")[0];
  }
  let status = "none";
  try {
    status = JSON.parse(await readFile(join(dir, "results.json"), "utf8")).tests?.[0]?.status ?? "CE";
  } catch {}
  const out = await readFile(join(dir, "outs", "a.out"), "utf8").catch(() => "");
  const outSize = await stat(join(dir, "outs", "a.out")).then((s) => s.size).catch(() => 0);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  return { status, out, outSize, err, secs: ((Date.now() - t0) / 1000).toFixed(1) };
}

console.log(`Sandbox check: user=${SANDBOX_USER} jobs=${JOBS_BASE}`);
await mkdir(JOBS_BASE, { recursive: true });
let failed = 0;
for (const [name, spec] of Object.entries(programs)) {
  const r = await runOne(name, spec);
  const ok = spec.check(r);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(30)} (${r.secs}s)  expected: ${spec.want}${ok ? "" : `  got: status=${r.status} ${r.err}`}`);
}
console.log(failed ? `\n${failed} check(s) FAILED: do not run a competition on this setup.` : "\nAll sandbox checks passed.");
process.exit(failed ? 1 : 0);
