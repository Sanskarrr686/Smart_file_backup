// Emergency stop: kills whatever is still listening on the project's ports (use if a terminal was closed without Ctrl+C).
const { spawnSync } = require("child_process");
const c = require("./common");
const ports = Object.values(c.PORTS);
const pids = new Set();
if (c.IS_WIN) {
  const out = spawnSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8" }).stdout || "";
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/.exec(line);
    if (m && ports.includes(Number(m[1]))) pids.add(m[2]);
  }
  pids.forEach((pid) => { spawnSync("taskkill", ["/pid", pid, "/T", "/F"], { stdio: "ignore" }); console.log(`stopped PID ${pid}`); });
} else {
  for (const p of ports) {
    const out = spawnSync("lsof", ["-t", `-iTCP:${p}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout || "";
    out.split(/\s+/).filter(Boolean).forEach((pid) => pids.add(pid));
  }
  pids.forEach((pid) => { try { process.kill(Number(pid), "SIGTERM"); console.log(`stopped PID ${pid}`); } catch (_) {} });
}
if (!pids.size) console.log("Nothing was running on ports " + ports.join(", "));
