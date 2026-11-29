// usage: node direct-team-c-test.js <teamCUserId> <role> <fileId> <versionId>
// example: node direct-team-c-test.js 38 Employee 28 30
require("dotenv").config();

const base = process.env.TEAM_C_BASE_URL;
const secret = process.env.TEAM_C_SERVICE_SECRET;
const [userId, role, fileId, versionId] = process.argv.slice(2);

if (!userId || !role) {
  console.log("usage: node direct-team-c-test.js <teamCUserId> <role> <fileId> <versionId>");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${secret}`,
  "X-TeamC-User-Id": String(userId),
  "X-TeamC-Role": role,
  "X-Correlation-ID": "direct_test_1",
};

async function call(label, path, options = {}) {
  console.log(`\n=== ${label} ===`);
  try {
    const res = await fetch(base + path, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) },
      signal: AbortSignal.timeout(15000),
    });
    console.log("HTTP", res.status);
    console.log((await res.text()).slice(0, 1500));
  } catch (e) {
    console.log("FAILED:", e.cause?.code || e.name, e.message);
  }
}

(async () => {
  await call("Storage report as " + role, "/api/v1/reports/storage");
  await call("Files list as " + role, "/api/v1/files");
  await call("Backups list as " + role, "/api/v1/backups");

  if (fileId && versionId) {
    // NOTE: this creates one real backup row in Team C
    await call("Create backup", "/api/v1/backups", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "direct-test-" + Date.now(),
      },
      body: JSON.stringify({
        user_id: Number(userId),
        file_id: Number(fileId),
        version_id: Number(versionId),
        backup_type: "FULL",
      }),
    });
  }
})();