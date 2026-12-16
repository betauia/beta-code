# Deploying beta-code

This guide is for whoever runs the servers. You do not need to know the code. It works for **one server or many**: you pick which *roles* run on which machine. Everything runs in Docker containers; nothing else has to be installed.

## 1. Roles: the building blocks

| Role | What it does | How many copies | Needs |
|---|---|---|---|
| **data** | Postgres (all data), Redis (job queue and logins), hourly backups | exactly **one** | disk |
| **web** | The website and API | **one or more** | little CPU |
| **judge** | Compiles and runs players' C++ in throwaway sandbox containers | **one or more** | CPU (this is the heavy part), Docker |
| **https** *(optional)* | Caddy: HTTPS and load balancing in front of the web copies | one per entry point | ports 80/443 |

Each server's `.env.prod` has one line, `COMPOSE_PROFILES=...`, that lists the roles it runs. The same files and commands work for every setup:

| Setup | Servers | Roles |
|---|---|---|
| **A. Everything on one machine** | 1 | `data,web,judge` (+ `https`) |
| **B. Judge on its own machine** (safer: untrusted code is away from the data) | 2 | server 1: `data,web,https`; server 2: `judge` |
| **C. Three-way split** | 3 | `data` / `web,https` / `judge` |
| **D. Redundant** (a failure of one machine does not stop the event) | 2 to many | several `web` and several `judge` copies, one `data`, a load balancer in front |

You can start with A and move to B, C or D later without changing anything else: copy the secrets, change the roles and the addresses.

## 2. What each server needs

- **Linux**, 64-bit (Ubuntu 22.04/24.04 or Debian 12 recommended).
- **Docker Engine 24+ with Compose v2.20 or newer** (`docker compose version`).
- Root or `docker` group access for the person installing.
- **Internet access for the installation** (pulling images and packages). Afterwards a closed network is fine. The only external thing the website uses is Google Fonts, fetched by players' browsers; without it the site shows a fallback font.
- **Correct time** (NTP) on every server: the competition start and end are enforced by the server clock.
- Sizing: see section 6. Rule of thumb for ~100 players: judge role 4 cores / 4 GB, web 1 core / 1 GB, data 2 cores / 2 GB (or all on one 4-core / 8 GB machine).
- A **DNS name** for the site if players should use a name rather than an IP address.

## 3. Setup A: everything on one server

```bash
git clone <repository-url> beta-code && cd beta-code
./deploy/init.sh                       # writes .env.prod with fresh random secrets; prints the admin password
alias bc='docker compose -f docker-compose.prod.yml --env-file .env.prod'
bc --profile build-only build          # build the images (the sandbox image is built once, used by the judge)
bc up -d                               # start

bc ps                                  # everything running / healthy
curl -s http://127.0.0.1:4321/api/health            # {"ok":true,"postgres":true,"redis":true}
bc exec runner node sandbox-check.js   # every line PASS
```

Then open the site (port 4321, or see section 5 for HTTPS), log in as `admin` with the password `init.sh` printed, and set the competition start and end under **Settings**. Run "Try a Solution" (Tests tab) once to confirm the judge works end to end.

Containers restart by themselves after a crash or reboot (`restart: unless-stopped`), as long as Docker starts on boot (`sudo systemctl enable docker`).

## 4. Setups B, C, D: several servers

Concept: **one `.env.prod` per server. The secrets are identical everywhere; `COMPOSE_PROFILES` and the addresses differ.** Example with a data server at `10.0.0.5`, a web server at `10.0.0.2` and a judge server at `10.0.0.3` (replace with your addresses; use private addresses).

**Step 1: data server (10.0.0.5).**
```bash
./deploy/init.sh data                  # creates .env.prod: COMPOSE_PROFILES=data, plus all the secrets
```
Edit `.env.prod`: set `DATA_BIND=10.0.0.5` (the private address Postgres and Redis listen on; never a public one). Start it: `bc up -d`.

**Step 2: web server (10.0.0.2).** Copy the secrets from the data server's `.env.prod` (`scp` the file, then edit). Set:
```
COMPOSE_PROFILES=web                  # add ",https" to run Caddy here too
DATABASE_URL=postgres://postgres:<POSTGRES_PASSWORD>@10.0.0.5:5432/beta_code
REDIS_URL=redis://:<REDIS_PASSWORD>@10.0.0.5:6379
WEB_BIND=0.0.0.0                      # only if a proxy/load balancer on ANOTHER machine must reach it
```
`bc --profile build-only build` is not needed here; `bc build web` then `bc up -d`.

**Step 3: judge server (10.0.0.3).** Same secrets file, then:
```
COMPOSE_PROFILES=judge
JUDGE_REDIS_URL=redis://judge:<REDIS_JUDGE_PASSWORD>@10.0.0.5:6379
WEB_URL=http://10.0.0.2:4321          # a web server, or the load balancer
DOCKER_GID=<stat -c %g /var/run/docker.sock>
```
`bc --profile build-only build` (builds the sandbox image too) then `bc up -d`, then `bc exec runner node sandbox-check.js`.

**Who must reach whom** (give this table to whoever manages the firewall):

| From | To | Port | Why |
|---|---|---|---|
| players | web servers or the load balancer | 443 (or 80 / 4321) | the website |
| web servers | data server | 5432, 6379 | Postgres, Redis |
| judge servers | data server | 6379 | job queue (limited `judge` Redis account) |
| judge servers | web servers or load balancer | 4321 (or its port) | fetch test cases |
| admin | each server | 22 | maintenance |

Players must **not** reach the data server or the judge servers. Warnings from Compose about unset variables that belong to other roles (for example `ADMIN_PASSWORD` on a judge server) are harmless.

### Setup D: redundancy (several copies)

What can run in several copies, verified by testing (a web server and a judge were killed in the middle of a 40-player load test; every submission still got its verdict, with no errors):

| If this fails... | ...what happens |
|---|---|
| a **web** server (with 2 or more) | The load balancer skips it within seconds; logins are in Redis, so players are not logged out. |
| a **judge** server (with 2 or more) | The others take over the queue. A job that was running on the dead judge is retried by another judge after about 30 seconds. |
| the **data** server | The site is down until it is back. This role cannot be duplicated by this setup alone: see below. |

Add copies by repeating the web or judge server steps on more servers (all with the same secrets). On a single machine you can also run several web copies with `bc up -d --scale web=2` (set `WEB_PORT=4321-4322` so each gets a port).

**The data role is the one weak spot.** Protect it with: the hourly backups, copied to another machine (`BACKUP_COPY_DIR`), and a rehearsed restore (section 8). If you need real database redundancy, use a replicated or managed Postgres and Redis service (many schools and clouds offer one) and point `DATABASE_URL` / `REDIS_URL` / `JUDGE_REDIS_URL` at it instead of running the data role yourself; the app only needs a standard Postgres 12+ and Redis 7 (judges need Redis ACL support to use the restricted account, otherwise give them the same URL as the web servers and accept that the judge can then see sessions).

## 5. HTTPS and the entry point

Players' browsers keep a login cookie, which is only sent over HTTPS when `COOKIE_SECURE=true` (the default), so the site needs HTTPS. Pick one:

**A. The school (or cloud) already has a reverse proxy / load balancer with HTTPS.** Point it at your web servers (`http://<web>:4321`). It must:
- health-check `GET /api/health` (200 = healthy),
- send `X-Forwarded-For` with the real client address and **overwrite** any value the client sent (the rate limits depend on it),
- need no sticky sessions (logins are shared through Redis).
Do not expose the web servers' port to players directly.

**B. The bundled Caddy (`https` role).** In `.env.prod`: add `https` to `COMPOSE_PROFILES`, set `SITE_ADDRESS=beta.example.com` (a name that points at this server, with ports 80/443 reachable from the internet so Let's Encrypt can issue a certificate), and, if the web servers are on other machines or you have several, `UPSTREAM="10.0.0.2:4321 10.0.0.3:4321"`. Caddy then spreads requests across them, health-checks each, and retries on another if one is down. For a school network without public access give Caddy a certificate from the school's own CA instead (see Caddy's `tls` option).

**C. Plain HTTP on a closed network** (only if HTTPS is truly impossible): `COOKIE_SECURE=false`, `WEB_BIND=0.0.0.0`, players use `http://<server>:4321`. Passwords then cross the network unencrypted; only on an isolated, trusted network.

## 6. Sizing

Measured on a development PC (8 cores / 16 threads, 16 GB, Docker Desktop, so a server may differ). One simulated player submits a C++ solution (70% correct, 15% wrong, 15% compile error), waits for the verdict, "thinks", repeats. See `loadtest/`.

| Players | Avg seconds between submissions | Judge concurrency | Submissions judged | Verdicts/min | Wait p50 | Wait p95 | Wait max | Errors |
|---|---|---|---|---|---|---|---|---|
| 100 | 60 | 4 | 249 | 123.5 | 1.03s | 1.55s | 2.08s | none |
| 100 | 8 | 2 | 380 | 209.4 | 18.43s | 21.45s | 23.00s | none |
| 100 | 8 | 4 | 537 | 325.1 | 8.20s | 9.77s | 10.78s | none |
| 100 | 8 | 8 | 725 | 476.1 | 2.58s | 4.70s | 6.23s | none |
| 100 | 8 | 15 | 794 | 522.0 | 2.09s | 3.68s | 4.79s | none |

"Wait" is the time from pressing Submit to seeing the verdict (the browser also polls every 0.5 s). A player thinking 60 s between submissions is realistic; 8 s is an extreme stress test where every player resubmits almost immediately.

How to read this: on this machine each judge "slot" handles about 1.3 submissions per second (a job is mostly container start-up plus the compiler, roughly 0.75 s), and the total flattens out at about **8 submissions per second** however many slots you add. A real event needs far less: 100 players who submit about once a minute produce about 100 submissions per minute (under 2 per second), where verdicts arrive in about a second. Even the 8-second stress case (100 players resubmitting almost non-stop) is handled with a wait of only 2 to 5 seconds at concurrency 8.

- **Recommended:** `CONCURRENCY` = number of cores minus 1 or 2 (the default is cores minus 1). More parallel jobs than cores only makes every job slower.
- **Memory:** every running sandbox may use up to 256 MB, so allow `CONCURRENCY × 256 MB` plus about 2 GB for the rest.
- **Disk:** the database stays small (a few MB per hundred players, mostly saved code). The judge's temporary files are deleted after every job. Docker images take about 2 GB.
- To test your own server: `npm run build:web && ./loadtest/run.sh 100 90 4 8` (players, seconds, concurrency, think-time). It uses a throwaway database and removes it afterwards.

## 7. Security

**The judge and the Docker socket.** The `runner` container needs the host's Docker socket (`/var/run/docker.sock`) to start sandbox containers. Anything that can talk to that socket can start containers with full access to that server. The judge's own code is small and only takes jobs from the queue, but to limit the damage of a hypothetical bug, run the **judge role on its own server** (section 4: it then has no database, no sessions and no player data within reach), or use **rootless Docker**.

**What a judge server can reach.** It connects to Redis with its own account (`judge`), which can only touch the job queue (`bull:*`); it cannot read login sessions or run admin commands. It fetches test cases from the web role over HTTP with the shared `RUNNER_SECRET`. It never talks to Postgres.

**What protects the server from players' code.** Players submit arbitrary C++ that is compiled and run. Every submission runs in its own container with:
no network at all; 1 CPU, 256 MB memory and no swap; at most 64 processes; a 20 MB limit per output file; a read-only filesystem (only the job folder and a small `/tmp` are writable); all Linux capabilities dropped; `no-new-privileges`; a non-root user; Docker's default seccomp syscall filter; and wall-clock limits (20 s compile, 2 s per test, the container killed on timeout).

**Hidden tests stay hidden.** A submission runs in two containers: the first compiles it and runs only the visible tests, and the hidden inputs are written into the job folder only after that container has exited. Nothing from the second run (output, errors) is ever shown to the player. The judge reads results only from regular files inside the job folder, never through a link the submission made, and cuts anything shown to the player to 64 KB.

**Cap the job folder's size.** The 20 MB limit is per file, so a hostile submission could still write many files. Put `JOBS_DIR` on a RAM disk with a size limit, so the worst case fills that and not the server's disk. On the judge server, before `bc up -d`:

```
echo 'tmpfs /srv/beta-jobs tmpfs size=2g,mode=0700 0 0' | sudo tee -a /etc/fstab && sudo mount /srv/beta-jobs
```

Size it at roughly 100 MB per parallel job (`CONCURRENCY`), at least 1 GB.

**Check it on your server.** `bc exec runner node sandbox-check.js` runs hostile test programs (fork bomb, memory hog, infinite output, network access, writing to the filesystem) and checks each is contained. Run it after every Docker or image change. Every line must say PASS.

### Other points

- Keep `.env.prod` private (`chmod 600`); it contains the database password and the admin password.
- Firewall: players may reach only the HTTPS port (the proxy or load balancer). Postgres, Redis and the judge never need to be reachable by players.
- Update now and then: `git pull`, rebuild, `up -d` (on each server). Run `bc exec runner node sandbox-check.js` again afterwards.
- The login rate limits assume the web role is only reachable through your proxy or load balancer, which must overwrite `X-Forwarded-For` (section 5). Verified: behind Caddy a client cannot fake its address.
- Postgres and Redis require passwords, but on a multi-server setup also restrict them by firewall to the servers that need them (section 4).

## 8. Running it

```bash
alias bc='docker compose -f docker-compose.prod.yml --env-file .env.prod'   # on each server
bc ps                      # what runs on this server
bc logs -f web runner      # live logs (errors are JSON lines)
bc restart web             # restart one part
bc down                    # stop this server's roles (data is kept)
```

**Never run `bc down -v`**: it deletes the volumes, and with them the database.

**Update:** on each server `git pull && bc --profile build-only build && bc up -d`, then `bc exec runner node sandbox-check.js` on judge servers.

**Backups.** The data role writes `backup/beta_code_<time>.sql.gz` every hour and keeps 7 days. Set `BACKUP_COPY_DIR` to a second location (network share, USB disk, synced folder) so every dump is also copied there, and `ALERT_WEBHOOK_URL` (Slack/Discord/ntfy) to be told if a backup fails. Restore into a fresh database:

```bash
gunzip -c backup/beta_code_XXXX.sql.gz | bc exec -T postgres psql -U postgres beta_code
```

**Monitoring.** Point an uptime monitor at `http://<web>:4321/api/health` of each web server (200 = Postgres and Redis reachable, 503 = something is down). With `ALERT_WEBHOOK_URL` set, the web servers also ping on server errors and crashes.

### Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Players log in but are immediately logged out | `COOKIE_SECURE=true` but the site is opened over plain HTTP. Use HTTPS or set `COOKIE_SECURE=false` (closed network only). |
| "Judge is busy" / verdicts take very long | The queue is backed up: check `bc logs runner`; raise `CONCURRENCY` if CPU is idle, or add cores. |
| Verdicts never arrive, status stays "Running" | The runner is down or cannot reach the web app. `bc ps`, `bc logs runner`. Check `RUNNER_SECRET` is the same for web and runner. |
| `sandbox-check.js` says FAIL | Do not run the event on this setup. Check the Docker version, the sandbox image (`--profile build-only build`) and `DOCKER_GID`. |
| runner: "permission denied" on the Docker socket | `DOCKER_GID` is wrong: `stat -c %g /var/run/docker.sock`. |
| `up` says `POSTGRES_PASSWORD` / `ADMIN_PASSWORD` / `RUNNER_SECRET` must be set | Fill in `.env.prod`. |
| `up` fails with "depends on undefined service" | Docker Compose is older than v2.20. Update the Compose plugin. |
| Signups from many players on one network get "Too many requests" | Per-IP limit of 10 signups per hour: players behind one shared address (for example a school NAT) all count as one IP. Raise it with `SIGNUP_LIMIT_PER_IP` (default 10) in `.env.prod` on the web servers, or ask players to register in advance. |

## 9. Competition-day checklist

- [ ] `bc ps` shows everything healthy; `/api/health` returns ok.
- [ ] `sandbox-check.js` all PASS (run it that morning).
- [ ] Admin password changed from any default; `.env.prod` is not in git.
- [ ] Competition start and end set under Settings; the banner at the top of the admin panel shows the right times in your timezone.
- [ ] "Try a Solution" on a couple of tasks gives the expected verdicts.
- [ ] Latest backup exists in `backup/` and (if configured) the second location. `restore` tried at least once on a test machine.
- [ ] A phone/laptop on the players' network can open the site and log in.
- [ ] Someone knows how to restart (`bc restart web runner`) and where the logs are.
