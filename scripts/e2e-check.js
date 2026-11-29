// End-to-end acceptance check through the public BFF (Team D) while `npm start` is running:  npm run check
// Real upload -> backup (Team A job + Team C copy/verify) -> Team B manifest + integrity -> restore -> byte-for-byte compare.
const crypto = require("crypto");

const BASE = process.env.BFF_URL || "http://127.0.0.1:4000";
const API = `${BASE}/api/v1/ui`;
const results = [];

function record(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m"}  ${name}${detail ? `  - ${detail}` : ""}`);
  return ok;
}

async function call(method, path, { token, body, headers = {}, raw = false } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  if (raw) return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()), res };
  let json = null;
  try { json = await res.json(); } catch (_) { /* no body */ }
  return { status: res.status, json, data: json?.data ?? json };
}

const items = (d) => (Array.isArray(d) ? d : d?.items || d?.versions || d?.files || []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

async function login(username) {
  const r = await call("POST", "/session", { body: { username, password: "Password@123" } });
  return r.status === 200 ? r.data.token : null;
}

async function main() {
  console.log(`Checking ${BASE}\n`);

  const health = await fetch(`${BASE}/health`).then((r) => r.ok).catch(() => false);
  if (!record("BFF reachable (is `npm start` running?)", health)) process.exit(1);

  const emp = await login("employee1");
  if (!record("Login as employee1", !!emp)) process.exit(1);
  const aud = await login("auditor1");
  record("Login as auditor1", !!aud);

  // Content with repeated blocks so deduplication has something to find.
  const block = crypto.randomBytes(64 * 1024);
  const original = Buffer.concat([block, crypto.randomBytes(32 * 1024), block, block]);
  const originalSha = sha(original);
  const fileName = `e2e-${Date.now()}.bin`;

  const form = new FormData();
  form.append("file", new Blob([original]), fileName);
  const up = await call("POST", "/files/upload", { token: emp, body: form, headers: { "Idempotency-Key": `e2e-upload-${Date.now()}` } });
  if (!record("Upload file (Team D -> Team C -> MinIO)", up.status === 201 && up.data?.file_id, `HTTP ${up.status}`)) {
    console.log(JSON.stringify(up.json, null, 2)); process.exit(1);
  }
  const fileId = up.data.file_id;

  const vers = await call("GET", `/files/${fileId}/versions`, { token: emp });
  const versionId = items(vers.data)[0]?.version_id;
  if (!record("Version history available", !!versionId, `version_id=${versionId}`)) process.exit(1);

  const key = `e2e-backup-${Date.now()}`;
  const bk = await call("POST", "/backups", { token: emp, body: { file_id: fileId, version_id: versionId }, headers: { "Idempotency-Key": key } });
  if (!record("Create backup (Team C + Team A job/lock)", [200, 201].includes(bk.status) && bk.data?.backup_id, `HTTP ${bk.status}`)) {
    console.log(JSON.stringify(bk.json, null, 2)); process.exit(1);
  }
  const backupId = bk.data.backup_id;

  const dup = await call("POST", "/backups", { token: emp, body: { file_id: fileId, version_id: versionId }, headers: { "Idempotency-Key": key } });
  record("Duplicate submission is idempotent (same backup_id)", String(dup.data?.backup_id) === String(backupId), `HTTP ${dup.status}`);

  let detail;
  let state;
  for (let i = 0; i < 60; i++) {
    detail = (await call("GET", `/backups/${backupId}`, { token: emp })).data || {};
    state = String(detail.state || detail.status || "").toUpperCase();
    if (["COMPLETED", "FAILED", "CANCELLED"].includes(state)) break;
    await sleep(1000);
  }
  record("Backup reaches COMPLETED (bytes copied + SHA-256 verified)", state === "COMPLETED", `state=${state}${detail.failure_reason ? " reason=" + detail.failure_reason : ""}`);

  for (let i = 0; i < 40 && detail.team_b_manifest_status !== "READY" && detail.team_b_manifest_status !== "FAILED"; i++) {
    await sleep(1000);
    detail = (await call("GET", `/backups/${backupId}`, { token: emp })).data || {};
  }
  record("Team B manifest READY (chunks + dedup + Merkle root)", detail.team_b_manifest_status === "READY", `status=${detail.team_b_manifest_status} merkle=${(detail.team_b_merkle_root || "").slice(0, 16)}...${detail.team_b_manifest_error ? " err=" + detail.team_b_manifest_error : ""}`);

  const vi = detail.verification_info || {};
  record("Team B integrity verification VERIFIED", vi.verified === true || String(vi.status).toUpperCase() === "VERIFIED", `verification_info=${JSON.stringify(vi).slice(0, 160)}`);

  const rs = await call("POST", `/files/${fileId}/versions/${versionId}/restore`, { token: emp });
  const restoreId = rs.data?.restore_id;
  if (!record("Restore request created", rs.status === 201 && !!restoreId, `HTTP ${rs.status}`)) {
    console.log(JSON.stringify(rs.json, null, 2));
  } else {
    let rstate = String(rs.data.state || rs.data.commit_status || "").toUpperCase();
    for (let i = 0; i < 20 && !["COMPLETED", "FAILED"].includes(rstate); i++) {
      await sleep(1000);
      const g = await call("GET", `/restores/${restoreId}`, { token: emp });
      rstate = String(g.data?.state || g.data?.commit_status || "").toUpperCase();
    }
    record("Restore COMPLETED", rstate === "COMPLETED", `state=${rstate}${rs.data?.error_message ? " error=" + rs.data.error_message : ""}`);

    const dl = await call("GET", `/restores/${restoreId}/download`, { token: emp, raw: true });
    record("Restored bytes match original (SHA-256 + size)", dl.status === 200 && sha(dl.buffer) === originalSha && dl.buffer.length === original.length,
      `HTTP ${dl.status}, ${dl.buffer.length}/${original.length} bytes`);
  }

  if (aud) {
    const forbidden = await call("POST", "/backups", { token: aud, body: { file_id: fileId, version_id: versionId }, headers: { "Idempotency-Key": `aud-${Date.now()}` } });
    record("Auditor is forbidden from creating backups (403)", forbidden.status === 403, `HTTP ${forbidden.status}`);
    const audit = await call("GET", "/audit", { token: aud });
    record("Auditor can read the audit log", audit.status === 200, `HTTP ${audit.status}`);
  }
  const empAudit = await call("GET", "/audit", { token: emp });
  record("Employee is forbidden from the audit log (403)", empAudit.status === 403, `HTTP ${empAudit.status}`);

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error("Check crashed:", e); process.exit(1); });
