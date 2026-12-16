# beta-code

A competitive coding platform where players solve programming problems against the clock, get instant feedback from an automated test runner, and climb a live leaderboard.

![Home page with competition countdown](images_README/homePage.png)

## Table of Contents

- [Overview](#overview)
- [How It Works](#how-it-works)
  - [1. Sign Up / Login](#1-sign-up--login)
  - [2. Wait for the Competition to Start](#2-wait-for-the-competition-to-start)
  - [3. Browse Tasks](#3-browse-tasks)
  - [4. Solve a Task](#4-solve-a-task)
  - [5. Track Your Progress](#5-track-your-progress)
  - [6. Leaderboard](#6-leaderboard)
  - [7. Admin Panel](#7-admin-panel)
- [Getting Started](#getting-started)

## Overview

beta-code runs timed coding competitions. An admin configures a start and end time, creates tasks with hidden test cases, and players race to solve as many as possible for points. Submissions are compiled and run against test cases automatically, with results (accepted, wrong answer, or compile error) shown immediately.

## How It Works

### 1. Sign Up / Login

New players create an account, existing players log in. Both forms are on the same card, toggled by tab.

| Login | Sign Up |
|---|---|
| ![Login form](images_README/Login.png) | ![Sign up form](images_README/Signup.png) |

Once logged in, the navbar shows the current username and a logout option.

![Navbar showing logged in user](images_README/NavigatorBar.png)

### 2. Wait for the Competition to Start

The homepage shows a live countdown to the competition's configured start time. Once the countdown hits zero, the page updates automatically and a **Go to Tasks** button appears.

![Competition is live, go to tasks button](images_README/GameLive.png)

### 3. Browse Tasks

Once the competition is live, players see the full task list with difficulty and point values, along with a running count of how many they've completed.

![All tasks list](images_README/TaskList.png)

### 4. Solve a Task

Each task has a description, starter code in an in-browser editor, and a **Run** button that compiles and executes the code against the task's test cases.

![Task editor with starter code](images_README/Task.png)

Results are shown right below the editor:

- **Wrong Answer** — shows the input, expected output, and the program's actual output.

  ![Wrong answer result](images_README/FaildTask.png)

- **Compile Error** — shows the raw compiler output so players can debug.

  ![Compile error result](images_README/CompileError.png)

- **Accepted** — the task is marked complete and points are awarded.

  ![Accepted result](images_README/CorrectSolved.png)

### 5. Track Your Progress

Completed tasks are highlighted in the task list with a checkmark, so players can see at a glance what's left.

![Completed tasks highlighted](images_README/ComplitedTaskList.png)

### 6. Leaderboard

The leaderboard shows a countdown to the competition's end time, a live score-progress chart per player, and a ranked table of players by points and tasks completed. (Work in progress)

![Leaderboard with score chart and rankings](images_README/Leaderboard.png)

### 7. Admin Panel

Admins get a separate panel with six tabs for managing the competition.

**Players** — view all registered players, their points and completed tasks, manually assign tasks, reset a player's password, and delete accounts. Search by name, sort by points, and export the leaderboard as CSV.

![Admin panel players tab](images_README/AdminPanel-Player.jpg)

**Tasks** — create new tasks with a name, description, starter code, point value, type, and difficulty, and manage existing ones.

![Admin panel create task form](images_README/AdminPanel-AddTask.png)

**Tests** — attach sample or hidden test cases (stdin input + expected output) to any task, optionally with a supporting data file. Duplicate a test to make a similar one, and use **Try a Solution** to run a reference solution against a task's tests (works any time and gives nobody points).

![Admin panel create test form](images_README/AdminPanel-AddTest.png)

Existing tests for a task can be reviewed and edited from the same tab:

![Admin panel viewing tests for a task](images_README/AdminPanel-EditTest.png)

![Admin panel try a solution](images_README/AdminPanel-TryASolution.jpg)

**Settings** — set the competition's start and end time (the leaderboard freezes 15 minutes before the end), or start the competition immediately.

![Admin panel competition settings](images_README/AdminPanel-Settings.png)

**Submissions** — every submission with its verdict; filter by player, task or result, and view the submitted code. Use it to settle disputes or spot copied code. Export as CSV.

**Audit** — a log of everything admins have done (who, what, when), 50 per page. Passwords and code are never logged.

A banner above the tabs always shows the competition's state (starts in…, running, ended).

![Admin panel audit log](images_README/AdminPanel-Audit.jpg)

## Getting Started

### Prerequisites
 
- Docker installed and running
- Node.js and npm installed
- Redis and Postgres (via Docker, started by `npm start`)
### Install
 
Run this in root to get all the packages:
 
```bash
npm run install:all
```
 
### Configure

Create one `.env` in the repo root (gitignored). The website, runner, database and backups all read it:

```
DATABASE_URL=postgres://postgres:<POSTGRES_PASSWORD>@127.0.0.1:5432/beta_code
REDIS_URL=redis://127.0.0.1:6379
POSTGRES_PASSWORD=<same password as in DATABASE_URL>
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<choose a strong password>
RUNNER_SECRET=<long random string>
```

`.env.example` lists every setting (including the production ones) with comments.

Optional:

```
ALERT_WEBHOOK_URL=<Slack/Discord webhook>   # pinged on 5xx errors, crashes and failed backups
BACKUP_COPY_DIR=<folder>                    # off-machine copy of every backup (synced/cloud/USB folder)
BACKUP_RCLONE_REMOTE=<remote:path>          # or upload backups with rclone (S3, Drive, B2, ...)
```

`RUNNER_SECRET` is required: the runner uses it to fetch test cases, and without it the endpoint refuses everyone.

### Launch the Services
 
Run this in root:
 
```bash
npm start
```
 
### Stopping the Services
 
To stop the services, press `Ctrl+C` in the terminal window, then run:
 
```bash
npm run stop
```
 
### Admin Panel
 
Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` (not committed; in production, `.env.prod`). The admin account is created/updated from them on startup. If unset, admin login is disabled.

### Backups

Everything (players, scores, tasks, tests, submissions, settings, audit log) lives in Postgres. `npm start` and `npm run prod` also run `./backup.sh loop`: a gzipped dump every hour in `backup/`, keeping 7 days. Run `./backup.sh` for a one-off dump. Set `BACKUP_COPY_DIR` or `BACKUP_RCLONE_REMOTE` to also copy every backup off this machine, and `ALERT_WEBHOOK_URL` to be told when a backup fails. `./backup.sh verify` restores the newest dump into a scratch database and compares row counts, so you know the backups work. Restore for real with:

```bash
gunzip -c backup/FILE.sql.gz | docker compose exec -T postgres psql -U postgres beta_code
```

Never run `docker compose down -v`, it deletes the data volumes.

### Production

**Deploying on a server:** see **[DEPLOYMENT.md](DEPLOYMENT.md)**. It is written for the person running the servers and works for **one server or many**: the app is split into three *roles* (data, web, judge) that you can put on one machine, spread across several, or repeat for redundancy. `./deploy/init.sh` writes the configuration with fresh secrets, `docker-compose.prod.yml` runs the chosen roles, and the guide covers requirements, HTTPS and load balancing, sizing, sandbox hardening, backups, troubleshooting and a competition-day checklist.

`npm start` runs the Astro **dev** server, which is fine for development but not for a real event. Without Docker containers for the app itself you can also run `npm run prod` (builds the site and runs the production server, the runner, Postgres, Redis and the hourly backups with auto-restart on this machine), and put HTTPS in front with the included `Caddyfile`.

Keep the app reachable only through the reverse proxy: the rate limits trust `X-Forwarded-For`, which a client connecting directly could fake. (Login is also limited per username across all IPs.) The session cookie is `Secure` in production, so the site must be served over HTTPS, unless you deliberately set `COOKIE_SECURE=false` on a closed network.

### Writing tasks

See **[TASK-AUTHORING.md](TASK-AUTHORING.md)**: how the judge compares output, the limits, visible vs hidden tests, a checklist per task, and common mistakes. A short version is on the admin **Tasks** and **Tests** tabs.

### Checking the judge and measuring capacity

```bash
npm run sandbox:check      # runs hostile test programs (fork bomb, memory hog, network, ...) and checks each is contained
./loadtest/run.sh 100 90 4 8   # 100 simulated players for 90 s, judge concurrency 4, avg 8 s between submissions
```

The load test uses a throwaway database and Redis db 2 (removed afterwards); run `npm run build:web` first. CI (`.github/workflows/ci.yml`) runs the type check, build, tests, a dependency audit, an image vulnerability scan and the sandbox check on pushes to `main` and on pull requests.

### Monitoring and admin tools

- `GET /api/health` returns 200 when Postgres and Redis are up, 503 otherwise. Point an uptime monitor at it.
- Admin panel > **Audit** and **Submissions** show what admins did and what players submitted.
- Players can change their own password on the **Account** page (click your name in the header); it also shows their recent submissions.

### Tests

```bash
cd frontend
npm test
```

Needs Docker (Postgres and Redis) running. About 30 tests cover login, lockouts, CSRF, password reset and change, admin permissions, the audit log, CSV export, task storage, and the rule that only the runner's Accepted verdict awards points. Tests use a throwaway `beta_code_test` database and Redis db 1, never your real data.
