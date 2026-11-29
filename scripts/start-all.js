// Starts MinIO + Team A + Team B + Team C + Team D together:  npm start
// Press Ctrl+C once to stop everything.
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const c = require("./common");

const cfg = c.loadConfig();
if (!cfg) { console.error("Not set up yet. Run:  npm run setup"); process.exit(1); }

const procs = [];
let stopping = false;
const COLORS = { MINIO: 35, A: 36, B: 33, C: 32, D: 34 };

function tag(name, line) {
  const col = COLORS[name] || 37;
  return `\x1b[${col}m[${name}]\x1b[0m ${line}`;
}

function launch(name, cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...(opts.env || {}) },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !c.IS_WIN,
    windowsHide: true,
  });
  const pipe = (stream) => {
    let buf = "";
    stream.on("data", (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      lines.forEach((l) => l.trim() && console.log(tag(name, l)));
    });
  };
  pipe(child.stdout); pipe(child.stderr);
  child.on("error", (e) => { console.error(tag(name, `failed to start: ${e.message}`)); shutdown(1); });
  child.on("exit", (code) => {
    if (!stopping) { console.error(tag(name, `exited unexpectedly (code ${code}). Stopping everything.`)); shutdown(1); }
  });
  procs.push({ name, child });
  return child;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (c.IS_WIN) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGTERM");
  } catch (_) { /* already gone */ }
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log("\nStopping all services...");
  procs.slice().reverse().forEach((p) => killTree(p.child));
  setTimeout(() => process.exit(code), 800);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function ensureBucket() {
  const { S3Client, CreateBucketCommand, HeadBucketCommand } = require(path.join(c.DIRS.c, "node_modules", "@aws-sdk", "client-s3"));
  const s3 = new S3Client({
    endpoint: `http://127.0.0.1:${c.PORTS.minioApi}`,
    region: "us-east-1",
    credentials: { accessKeyId: cfg.minio.user, secretAccessKey: cfg.minio.password },
    forcePathStyle: true,
  });
  try { await s3.send(new HeadBucketCommand({ Bucket: cfg.minio.bucket })); return; } catch (_) { /* create it */ }
  await s3.send(new CreateBucketCommand({ Bucket: cfg.minio.bucket }));
  console.log(`Created bucket '${cfg.minio.bucket}'`);
}

async function main() {
  // --- pre-flight
  const missing = [];
  if (!fs.existsSync(c.minioBinary())) missing.push("MinIO binary (tools/minio)");
  if (!c.teamAJar()) missing.push("Team A jar (team-a-scheduler/target) - Java/Maven build did not finish");
  if (!c.venvPython()) missing.push("Team B Python environment (team-b-deduplication-integrity/.venv)");
  if (!fs.existsSync(path.join(c.DIRS.c, ".env"))) missing.push("team-c-database/.env");
  if (!fs.existsSync(path.join(c.DIRS.d, "frontend", "dist", "index.html"))) missing.push("built frontend (team-d-bff/frontend/dist)");
  if (missing.length) {
    console.error("Cannot start - missing:\n  - " + missing.join("\n  - ") + "\nRun  npm run setup  and fix anything it reports.");
    process.exit(1);
  }
  const java = c.javaInfo();
  const javaEnv = java && java.home ? { JAVA_HOME: java.home } : {};

  // --- 1. MinIO
  launch("MINIO", c.minioBinary(), ["server", path.join(c.DIRS.minio, "data"), "--address", `127.0.0.1:${c.PORTS.minioApi}`, "--console-address", `127.0.0.1:${c.PORTS.minioConsole}`], {
    cwd: c.DIRS.minio,
    env: { MINIO_ROOT_USER: cfg.minio.user, MINIO_ROOT_PASSWORD: cfg.minio.password },
  });
  await c.waitFor(`http://127.0.0.1:${c.PORTS.minioApi}/minio/health/live`, "MinIO", 60000);
  await ensureBucket();
  console.log("MinIO ready.");

  // --- 2/3. Team A + Team B start in parallel
  launch("A", "java", ["-jar", c.teamAJar()], { cwd: c.DIRS.a, env: javaEnv });
  launch("B", c.venvPython(), ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(c.PORTS.b)], {
    cwd: c.DIRS.b,
    env: {
      PYTHONUNBUFFERED: "1",
      STORAGE_PROVIDER: "minio",
      STORAGE_ENDPOINT: `http://127.0.0.1:${c.PORTS.minioApi}`,
      STORAGE_ACCESS_KEY: cfg.minio.user,
      STORAGE_SECRET_KEY: cfg.minio.password,
      STORAGE_BUCKET: cfg.minio.bucket,
      STORAGE_USE_SSL: "false",
    },
  });
  await Promise.all([
    c.waitFor(`http://127.0.0.1:${c.PORTS.a}/api/v1/health`, "Team A", 120000),
    c.waitFor(`http://127.0.0.1:${c.PORTS.b}/ready`, "Team B", 60000),
  ]);
  console.log("Team A and Team B ready.");

  // --- 4. Team C (needs DB + bucket + A/B)
  launch("C", process.execPath, ["server.js"], { cwd: c.DIRS.c });
  await c.waitFor(`http://127.0.0.1:${c.PORTS.c}/ready`, "Team C (check MySQL is running and .env credentials)", 60000);
  console.log("Team C ready.");

  // --- 5. Team D
  launch("D", process.execPath, ["src/server.js"], { cwd: c.DIRS.d });
  await c.waitFor(`http://127.0.0.1:${c.PORTS.d}/health`, "Team D", 60000);

  console.log("\n\x1b[1m\x1b[32m==================================================");
  console.log("  ALL SERVICES RUNNING");
  console.log(`  Open the app:      http://localhost:${c.PORTS.d}`);
  console.log("  Logins (password Password@123):  admin1 | employee1 | employee2 | auditor1");
  console.log(`  MinIO console:     http://localhost:${c.PORTS.minioConsole}  (user ${cfg.minio.user})`);
  console.log("  Press Ctrl+C to stop everything.");
  console.log("==================================================\x1b[0m\n");
}

main().catch((e) => { console.error(`\nStartup failed: ${e.message}`); shutdown(1); });
