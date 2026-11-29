# Smart File Backup System - integrated project

Four team modules wired together so the whole system runs on one Windows PC, from VS Code, with two commands.

| Team | Folder | Tech | Port | Role |
|---|---|---|---|---|
| A (OS) | `team-a-scheduler` | Java 21 / Spring Boot | 8081 | Job queue, scheduling policies, file locks, deadlock detection |
| B (DSA) | `team-b-deduplication-integrity` | Python / FastAPI | 8000 | Chunking, dedup, AVL/RB-tree index, Merkle-tree integrity |
| C (DBMS) | `team-c-database` | Node / Express + **MySQL** | 3000 | Users, files, versions, backups, restores, audit (system of record) |
| D (Frontend + BFF) | `team-d-bff` (+ `frontend/`) | Node / Express + React | **4000** | The only thing the browser talks to |
| Shared | `tools/minio` | MinIO (downloaded by setup) | 9000 / 9001 | Object storage for original, backup, restored and chunk files |

```
Browser -> Team D (4000) -> Team C (3000) -> MySQL
                                |-> Team A (8081)   schedule job + file lock
                                |-> MinIO (9000)    copy + SHA-256 verify the backup object
                                '-> Team B (8000) -> MinIO   chunk, dedup, Merkle root
```

## 1. Prerequisites (Windows)

You already have Node.js and MySQL. You also need three more things, because Team A is Java and Team B is Python:

Open **PowerShell** and run (skip any you already have):

```powershell
winget install EclipseAdoptium.Temurin.21.JDK
winget install Apache.Maven
winget install Python.Python.3.12
```

Then **close and reopen VS Code** so the new programs are found. Check in the VS Code terminal:

```powershell
node -v        # 18 or newer
java -version  # must say 21 (Team A refuses to build on other versions)
mvn -v
python --version   # 3.10 or newer
```

Make sure the **MySQL service is running** and you know the `root` (or other admin) password. Internet is needed during setup only.

## 2. First-time setup (once)

1. In VS Code: **File > Open Folder...** and choose this `smart-file-backup-system` folder.
2. Open a terminal: **Terminal > New Terminal**.
3. Run:

```powershell
npm run setup
```

It asks for your MySQL host / port / user / password (press Enter for `127.0.0.1`, `3306`, `root`), then automatically:
installs the Node packages, creates the `smart_file_backup_system` database with all tables and demo users,
generates random secrets and the `.env` files, builds the React frontend, creates Team B's Python virtual environment,
downloads MinIO, and builds Team A's jar. This takes a few minutes the first time.

If it ends with a list of "things that still need attention", install what it names, reopen VS Code and run `npm run setup` again (it is safe to repeat).

## 3. Run the system

```powershell
npm start
```

Wait for the green **ALL SERVICES RUNNING** banner (about 30-60 s), then open **http://localhost:4000**.
Press **Ctrl+C** in the terminal to stop everything. If a terminal was closed abruptly and ports stay busy, run `npm run stop`.

**Demo logins** (password for all: `Password@123`)

| Username | Role | Can do |
|---|---|---|
| `employee1`, `employee2` | Employee | Upload, back up and restore their own files |
| `admin1` | IT Admin | Everything, all users' files, user management, audit, reports |
| `auditor1` | Auditor | Read-only: files, backups, restores, audit, reports |

## 4. Prove it works end to end

With the system running, in a second terminal:

```powershell
npm run check
```

It logs in, uploads a real file, creates a backup (Team C + Team A job/lock), waits for the Team B manifest and Merkle verification,
restores it, downloads it and compares SHA-256 and size with the original. It also checks duplicate-submission idempotency and role restrictions. Every line should say PASS.

Manual demo in the browser: log in as `employee1` -> **Files** -> upload a file -> **Backup** -> watch **Backups/Dashboard** (queue, dedup ratio, integrity)
-> **Restore** -> pick the file/version -> **Download File**. Log in as `auditor1` to show the read-only audit log and reports.
MinIO console: http://localhost:9001 (user and password are in `config.local.json`).

## 5. What was fixed while integrating

* **Missing database.** The archive had only incremental migrations and no base schema (Team C's own README says so). `database/schema.sql` rebuilds all 11 tables from the SQL that `server.js` really executes, with the 003-006 migration columns already merged in, plus roles, retention policies, a storage location and demo users.
* **Team D's frontend was inside Team B's folder**, and Team B's folder also contained a stale duplicate of the Team D backend (`src/`, `test/`, `docs/`, etc.). The frontend now lives in `team-d-bff/frontend`; the stale copy was removed.
* **Restore never finished in live mode.** Team D created the restore at Team C (status `PENDING`) but never called Team C's commit step and had no download route. The BFF now commits the restore, maps Team C's `commit_status` to the `state` the UI reads, offers `GET /api/v1/ui/restores/:id/download` (ownership-checked proxy to Team C), and the Restore page downloads through it. Retry now re-runs the commit.
* **Docker and cloud assumptions removed from the default path.** Everything points at `127.0.0.1` and a local MinIO instead of Docker Desktop / Backblaze B2 / hard-coded LAN IPs. The compose file is kept (folder name fixed) as an optional alternative but is not what the instructions use.
* **Credentials.** The Team C `.env` in the zip contained a MySQL password and Backblaze B2 keys. They are **not** copied into this project; setup generates fresh secrets. Because they were in a shared zip, rotate the MySQL password and revoke/recreate that B2 key.
* Removed junk: old `server_*.js` copies, scratch SQL file, `t10000.bin`, `__pycache__`, `.pytest_cache`.

The contracts between the services (Team C to A: lock + job; Team C to B: storage-backed `dedup/compute`; Team D to all three) already matched, so no changes were needed there.

## 6. Notes and limitations

* **Not run on a live stack by me.** My environment had no MySQL, MinIO, Maven or pip access, so I could check syntax, Team C's 12 mock tests (all pass) and the contracts by reading the code, but I could not boot all five services together. `npm run check` is the real proof; if any line fails, paste its output to me and I will fix it.
* Team A keeps its jobs in memory (H2) and Team C keeps them in MySQL. If you wipe the database, restart everything together, otherwise Team A can answer `409 DUPLICATE_JOB` for reused ids.
* Team C uses a single MySQL connection (noted in the team's CHANGES.md). Fine for a demo; move to a connection pool before real load testing.
* Each team's own test suites are untouched: `team-c-database` -> `npm test`, `team-d-bff` -> `npm test`, `team-b-deduplication-integrity` -> `.venv\Scripts\python -m pip install -r requirements-dev.txt` then `python -m pytest -q`, `team-a-scheduler` -> `mvn verify`.
* The guide's KPI evidence (benchmarks, load tests, OpenAPI contracts) is each team's own deliverable; Team A has `openapi.yaml`, Team C `openapi.json` and Team B `benchmarks/`.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| `Could not connect to MySQL` | Start the MySQL service (`services.msc`), check user/password, run `npm run setup` again |
| `Java ... needs JDK 21 exactly` | Install Temurin 21, make sure `java -version` says 21 (set `JAVA_HOME`), reopen VS Code |
| `Port 8081 / 3000 / 4000 ... in use` | `npm run stop`, or close the program using that port |
| Team C never becomes ready | MySQL not running or wrong password in `team-c-database/.env`; MinIO failed to start (see `[MINIO]` lines) |
| Backup stuck at `team_b_manifest_status: FAILED` | Read `team_b_manifest_error` in the backup details; check the `[B]` log lines |
| Login says invalid credentials | Re-run `npm run setup` (re-seeds the demo users if missing); password is `Password@123` |
| Want to start from scratch | Drop the `smart_file_backup_system` database in MySQL, delete `config.local.json` and `tools/minio/data`, run `npm run setup` |

## 8. Folder layout

```
smart-file-backup-system/
  package.json            npm run setup | start | check | stop
  config.local.json       generated: DB login, MinIO login, shared secrets (never commit)
  database/schema.sql     full MySQL schema + demo data
  scripts/                setup.js, start-all.js, e2e-check.js, stop.js
  tools/minio/            MinIO binary + object data (created by setup)
  team-a-scheduler/       Java scheduler
  team-b-deduplication-integrity/   Python dedup + integrity
  team-c-database/        Node metadata API (+ migrations, OpenAPI)
  team-d-bff/             Node BFF; frontend/ = React app (built into frontend/dist)
  docker-compose.yml      optional alternative, not used by the steps above
```
