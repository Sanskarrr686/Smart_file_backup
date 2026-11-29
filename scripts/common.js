// Shared helpers for setup.js / start-all.js / stop.js  (pure Node, no dependencies)
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const DIRS = {
  a: path.join(ROOT, "team-a-scheduler"),
  b: path.join(ROOT, "team-b-deduplication-integrity"),
  c: path.join(ROOT, "team-c-database"),
  d: path.join(ROOT, "team-d-bff"),
  frontend: path.join(ROOT, "team-d-bff", "frontend"),
  minio: path.join(ROOT, "tools", "minio"),
};
const CONFIG_FILE = path.join(ROOT, "config.local.json");
const IS_WIN = process.platform === "win32";

const PORTS = { a: 8081, b: 8000, c: 3000, d: 4000, minioApi: 9000, minioConsole: 9001 };

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return null;
  return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

// Run a command and capture output (used for version checks). shell:true so .cmd files work on Windows.
function capture(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, { shell: IS_WIN, encoding: "utf8", ...opts });
  return {
    ok: r.status === 0,
    status: r.status,
    out: `${r.stdout || ""}${r.stderr || ""}`,
    error: r.error,
  };
}

// Run a command with live output.
function run(cmd, args, opts = {}) {
  console.log(`\n> ${cmd} ${args.join(" ")}   (in ${path.relative(ROOT, opts.cwd || ROOT) || "."})`);
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: IS_WIN, ...opts });
  return r.status === 0;
}

function javaInfo() {
  const r = capture("java", ["-XshowSettings:properties", "-version"]);
  if (!r.ok && !/version/i.test(r.out)) return null;
  const ver = /version "(\d+)(?:\.(\d+))?/.exec(r.out);
  const home = /java\.home = (.+)/.exec(r.out);
  return {
    major: ver ? Number(ver[1]) : NaN,
    home: home ? home[1].trim() : null,
    raw: (/version "[^"]+"/.exec(r.out) || [""])[0],
  };
}

function mavenOk() {
  return capture("mvn", ["-v"]).ok;
}

// Returns { cmd, args } to launch Python 3.10+, or null.
function findPython() {
  const candidates = IS_WIN
    ? [["py", ["-3"]], ["python", []], ["python3", []]]
    : [["python3", []], ["python", []]];
  for (const [cmd, pre] of candidates) {
    const r = capture(cmd, [...pre, "--version"]);
    if (r.ok) {
      const m = /Python (\d+)\.(\d+)/.exec(r.out);
      if (m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 10))) {
        return { cmd, pre, version: `${m[1]}.${m[2]}` };
      }
    }
  }
  return null;
}

function venvPython() {
  const p = IS_WIN
    ? path.join(DIRS.b, ".venv", "Scripts", "python.exe")
    : path.join(DIRS.b, ".venv", "bin", "python");
  return fs.existsSync(p) ? p : null;
}

function minioBinary() {
  return path.join(DIRS.minio, IS_WIN ? "minio.exe" : "minio");
}

function minioUrl() {
  const os = IS_WIN ? "windows-amd64/minio.exe" : process.platform === "darwin"
    ? `darwin-${process.arch === "arm64" ? "arm64" : "amd64"}/minio`
    : `linux-${process.arch === "arm64" ? "arm64" : "amd64"}/minio`;
  return `https://dl.min.io/server/minio/release/${os}`;
}

function teamAJar() {
  const t = path.join(DIRS.a, "target");
  if (!fs.existsSync(t)) return null;
  const jars = fs.readdirSync(t).filter((f) => f.endsWith(".jar") && !f.endsWith("-plain.jar") && !f.endsWith(".original"));
  return jars.length ? path.join(t, jars[0]) : null;
}

async function waitFor(url, label, timeoutMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch (_) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`${label} did not become ready at ${url} within ${Math.round(timeoutMs / 1000)}s`);
}

module.exports = {
  ROOT, DIRS, CONFIG_FILE, IS_WIN, PORTS,
  loadConfig, saveConfig, capture, run, javaInfo, mavenOk, findPython, venvPython,
  minioBinary, minioUrl, teamAJar, waitFor,
};
