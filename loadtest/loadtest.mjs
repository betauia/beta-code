// Load test: N simulated players sign up, then keep submitting solutions for DURATION seconds.
// Measures how long players wait for a verdict. Run it against a THROWAWAY deployment (see run.sh),
// never against the real competition: it creates accounts and fills the queue.
//
//   node loadtest/loadtest.mjs --base http://127.0.0.1:4410 --users 50 --duration 60 --think 8
//
// --think is the average seconds a player "thinks" between submissions (a real player: 30-120).

const arg = (name, def) => {
  const i = process.argv.indexOf("--" + name);
  return i > -1 ? process.argv[i + 1] : def;
};
// --base may list several web servers (comma separated): every request goes to a random one,
// which proves that logins and results work no matter which copy answers.
const BASES = arg("base", "http://127.0.0.1:4321").split(",");
const BASE = BASES[0];
// Players are registered on these servers instead (default: same as --base). Needed behind a real load balancer,
// which overwrites X-Forwarded-For and so makes every simulated player look like one IP for the signup rate limit.
const SIGNUP_BASES = arg("signup-base", BASES.join(",")).split(",");
const USERS = Number(arg("users", 50));
const DURATION = Number(arg("duration", 60)) * 1000;
const THINK = Number(arg("think", 8));
const TASK = arg("task", "1"); // task 1 = "Multiply Two Numbers" in the default data
const RUN = Date.now().toString(36);

const SOLUTIONS = {
  ok: '#include <iostream>\nint main(){long long a,b;std::cin>>a>>b;std::cout<<a*b<<"\\n";}',
  wa: "#include <iostream>\nint main(){std::cout<<1;}",
  ce: "int main(){ this is not c++ }",
};
const pick = () => {
  const r = Math.random();
  return r < 0.7 ? "ok" : r < 0.85 ? "wa" : "ce"; // most attempts compile; a few fail, like real life
};

async function api(path, { method = "GET", body, cookie, ip, bases = BASES } = {}) {
  const base = bases[Math.floor(Math.random() * bases.length)];
  const res = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: base,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(ip ? { "X-Forwarded-For": ip } : {}), // dodge the per-IP signup limit (a dev/test deployment trusts it)
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  return { status: res.status, data, setCookie: res.headers.get("set-cookie") };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expo = (mean) => -Math.log(1 - Math.random()) * mean;

async function register(i) {
  const ip = `10.${(i >> 8) & 255}.${i & 255}.1`;
  const res = await api("/api/user/signup", { method: "POST", ip, bases: SIGNUP_BASES, body: { username: `lt${RUN}_${i}`, password: "loadtest-pw" } });
  if (res.status !== 201) throw new Error(`signup ${i} failed: ${res.status} ${JSON.stringify(res.data)}`);
  return res.setCookie.split(";")[0];
}

const lat = [];          // submit -> verdict, ms
const submitMs = [];     // time for the submit request itself, ms
const verdicts = {};
const errors = {};
let submitted = 0;
const bump = (o, k) => (o[k] = (o[k] ?? 0) + 1);

async function player(cookie, deadline) {
  await sleep(Math.min(Math.random() * THINK * 1000, DURATION / 2)); // stagger
  while (Date.now() < deadline) {
    const t0 = Date.now();
    const sub = await api("/api/problems/submit", { method: "POST", cookie, body: { problemId: TASK, code: SOLUTIONS[pick()] } });
    submitMs.push(Date.now() - t0);
    if (sub.status !== 200) {
      bump(errors, `submit ${sub.status}`);
      await sleep(2000);
      continue;
    }
    submitted++;
    let done = false;
    while (!done && Date.now() < deadline + 120_000) {
      await sleep(500); // the real client polls every 500 ms too
      const st = await api(`/api/problems/status?jobId=${sub.data.jobId}`, { cookie });
      if (st.status !== 200) { bump(errors, `status ${st.status}`); continue; }
      if (st.data.state === "completed" || st.data.state === "failed") {
        lat.push(Date.now() - t0);
        bump(verdicts, st.data.result?.verdict ?? st.data.state);
        done = true;
      }
    }
    if (!done) bump(errors, "timeout waiting for verdict");
    // stay under the 10 submissions/min/user limit; never sleep past the end of the test
    await sleep(Math.min(Math.max(6500, expo(THINK * 1000)), Math.max(0, deadline - Date.now())));
  }
}

const pct = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : NaN);
const sec = (ms) => (Number.isNaN(ms) ? "n/a" : (ms / 1000).toFixed(2) + "s");

console.log(`Registering ${USERS} players on ${BASE} ...`);
const cookies = [];
for (let i = 0; i < USERS; i += 10) {
  const batch = await Promise.all(Array.from({ length: Math.min(10, USERS - i) }, (_, k) => register(i + k)));
  cookies.push(...batch);
}
console.log(`Running for ${DURATION / 1000}s, average think time ${THINK}s ...`);
const start = Date.now();
await Promise.all(cookies.map((c) => player(c, start + DURATION)));
const elapsed = (Date.now() - start) / 1000;

console.log("\n=== Results ===");
console.log(`players: ${USERS}   submissions: ${submitted}   verdicts: ${lat.length}   duration: ${elapsed.toFixed(0)}s`);
console.log(`throughput: ${((lat.length / elapsed) * 60).toFixed(1)} verdicts/min`);
console.log(`time to verdict: p50 ${sec(pct(lat, 50))}   p95 ${sec(pct(lat, 95))}   p99 ${sec(pct(lat, 99))}   max ${sec(Math.max(...lat, 0))}`);
console.log(`submit request: p50 ${sec(pct(submitMs, 50))}   p95 ${sec(pct(submitMs, 95))}`);
console.log("verdicts:", JSON.stringify(verdicts));
console.log("errors:", JSON.stringify(errors));
