// run: node watch-backup.js <backupId>
require("dotenv").config();
const id = process.argv[2];
const t0 = Date.now();
let last = "";
const timer = setInterval(async () => {
  try {
    const res = await fetch(`${process.env.TEAM_C_BASE_URL}/api/v1/backups/${id}`, {
      headers: {
        Authorization: `Bearer ${process.env.TEAM_C_SERVICE_SECRET}`,
        "X-TeamC-User-Id": "40",
        "X-TeamC-Role": "Employee",
      },
      signal: AbortSignal.timeout(5000),
    });
    const body = await res.json();
    const line = JSON.stringify(body.data ?? body);
    if (line !== last) {
      console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] HTTP ${res.status} ${line}`);
      last = line;
    }
  } catch (e) { console.log("poll failed:", e.message); }
}, 1000);
setTimeout(() => { clearInterval(timer); console.log("done"); }, 120000);