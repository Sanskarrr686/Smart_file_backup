const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const bcrypt = require("bcryptjs");

process.env.NODE_ENV = "test";
process.env.DOTENV_CONFIG_QUIET = "true";
process.env.PORT = "0";
const testServiceSecret = require("node:crypto").randomBytes(32).toString("hex");
process.env.TEAM_D_SERVICE_SECRET = testServiceSecret;
process.env.MINIO_ENDPOINT = "http://minio.invalid";
process.env.MINIO_ACCESS_KEY = "mock";
process.env.MINIO_SECRET_KEY = "mock";
process.env.MINIO_REGION = "us-east-1";
process.env.TEAM_A_BASE_URL = "http://team-a.mock";
process.env.TEAM_B_BASE_URL = "";

const s3Calls = [];
const mockObjects = new Map();
const mockChunksByHash = new Map();
const mockVersionChunks = new Map();
const teamACalls = [];
const teamAJobs = new Map();
const backupRows = new Map();
const backupIdsByKey = new Map();
const teamALeases = new Map();
let nextChunkId = 1;
let nextBackupId = 51;
mockObjects.set("version-100", Buffer.from("restore bytes"));
const mockBackupStates = new Map([[50, "COMPLETED"]]);
let failPut = false;
let failFileInsert = true;
let failReadinessCheck = false;
let fileInsertCalls = 0;
let mockUploadRecord = null;
let failTeamASchedule = null;
const loginPasswordHash = bcrypt.hashSync("CorrectPassword123", 4);
teamAJobs.set("backup-50", { jobId: "backup-50", backupId: "50", userId: "1", fileId: "10", backupType: "BACKUP", state: "COMPLETED" });
teamAJobs.set("backup-60", { jobId: "backup-60", backupId: "60", userId: "2", fileId: "20", backupType: "BACKUP", state: "COMPLETED" });
class MockS3Client { async send(command) { s3Calls.push(command); if (command.constructor.name === "PutObjectCommand" && failPut) throw new Error("mock storage failure"); if (command.constructor.name === "PutObjectCommand") mockObjects.set(command.input.Key, Buffer.from(command.input.Body)); if (command.constructor.name === "GetObjectCommand") { const value = mockObjects.get(command.input.Key); if (!value) throw Object.assign(new Error("not found"), { name: "NoSuchKey" }); return { Body: { transformToByteArray: async () => value } }; } if (command.constructor.name === "DeleteObjectCommand") mockObjects.delete(command.input.Key); return {}; } }
class PutObjectCommand { constructor(input) { this.input = input; } }
class DeleteObjectCommand { constructor(input) { this.input = input; } }
class GetObjectCommand { constructor(input) { this.input = input; } }
class HeadBucketCommand { constructor(input) { this.input = input; } }

const fakeDb = {
    connect() {},
    beginTransaction(callback) { callback(null); },
    commit(callback) { callback(null); },
    rollback(callback) { callback(null); },
    query(sql, params, callback) {
        if (typeof params === "function") { callback = params; params = []; }
        const q = sql.replace(/\s+/g, " ").trim().toLowerCase();
        let rows = [];
        if (q.startsWith("select team_a_job_state, team_a_lease_id, team_b_manifest_status")) {
            if (failReadinessCheck) {
                callback(new Error("integration migrations are missing"));
            } else {
                callback(null, []);
            }
            return;
        } else if (q.startsWith("select u.user_id, u.username, u.password_hash")) {
            if (params[0] === "employee" || params[0] === "employee@example.com") {
                rows = [{ user_id: 1, username: "employee", password_hash: loginPasswordHash, is_active: 1, role_name: "Employee" }];
            } else if (params[0] === "disabled") {
                rows = [{ user_id: 7, username: "disabled", password_hash: loginPasswordHash, is_active: 0, role_name: "Employee" }];
            }
        } else if (q.includes("from users u join roles r")) {
            const id = Number(params[0]);
            const roles = { 1: "Employee", 2: "IT Admin", 3: "Auditor" };
            if (id === 7) rows = q.includes("as role") ? [{ user_id: id, is_active: 0, role: "Employee" }] : [{ user_id: id, is_active: 0, role_name: "Employee" }];
            else if (roles[id]) rows = q.includes("as role") ? [{ user_id: id, is_active: 1, role: roles[id] }] : [{ user_id: id, is_active: 1, role_name: roles[id] }];
        } else if (q.startsWith("select file_id, source_path as object_key")) {
            rows = [{ file_id: 10, object_key: "version-100" }];
        } else if (q.includes("from files where file_id")) {
            const owners = { 10: 1, 20: 2 };
            if (owners[Number(params[0])]) rows = [{ user_id: owners[Number(params[0])] }];
        } else if (q.includes("from file_versions v join files f")) {
            const owners = { 100: 1, 200: 2 };
            if (owners[Number(params[0])]) rows = [{ user_id: owners[Number(params[0])] }];
        } else if (q.startsWith("select team_a_lease_id from backup_jobs")) {
            rows = [{ team_a_lease_id: teamALeases.get(Number(params[0])) || null }];
        } else if (q.startsWith("select backup_id, state, correlation_id from backup_jobs where backup_id")) {
            const row = backupRows.get(Number(params[0]));
            if (row) rows = [{ user_id: row.user_id, state: mockBackupStates.get(row.backup_id), correlation_id: row.correlation_id }];
        } else if (q.startsWith("select user_id, state, correlation_id from backup_jobs where backup_id")) {
            const row = backupRows.get(Number(params[0]));
            if (row) rows = [{ user_id: row.user_id, state: mockBackupStates.get(row.backup_id), correlation_id: row.correlation_id }];
        } else if (q.includes("from backup_jobs where backup_id")) {
            const owners = { 50: 1, 60: 2 };
            if (owners[Number(params[0])]) rows = [{ user_id: owners[Number(params[0])] }];
            else if (backupRows.has(Number(params[0]))) rows = [{ user_id: backupRows.get(Number(params[0])).user_id }];
        } else if (q.startsWith("select version_id, version_number")) {
            rows = [{ version_id: 100, version_number: 1 }];
        } else if (q.startsWith("select fv.object_key, f.source_path")) {
            rows = [{ object_key: "version-100", source_path: "version-100", checksum: require("node:crypto").createHash("sha256").update("restore bytes").digest("hex"), size_bytes: 13 }];
        } else if (q.startsWith("select backup_id, state, correlation_id from backup_jobs where idempotency_key")) {
            const backupId = backupIdsByKey.get(params[0]);
            if (backupId) rows = [{ backup_id: backupId, state: mockBackupStates.get(backupId), correlation_id: "test-correlation" }];
        } else if (q.startsWith("insert into backup_jobs")) {
            const backupId = nextBackupId++;
            mockBackupStates.set(backupId, "REQUESTED");
            backupRows.set(backupId, { backup_id: backupId, user_id: Number(params[0]), file_id: Number(params[1]), version_id: Number(params[2]), backup_type: params[3], idempotency_key: params[4], correlation_id: params[5] });
            backupIdsByKey.set(params[4], backupId);
            callback(null, { insertId: backupId }); return;
        } else if (q.startsWith("update backup_jobs set team_a_lease_id=null")) {
            teamALeases.delete(Number(params[0])); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set team_a_lease_id=")) {
            teamALeases.set(Number(params[1]), params[0]); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set team_a_job_state=")) {
            const row = backupRows.get(Number(params[1]));
            if (row) row.team_a_job_state = params[0];
            callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set state='failed', failure_reason='team_a_job_failed'")) {
            const backupId = Number(params[0]);
            const canFail = ["REQUESTED", "RUNNING"].includes(mockBackupStates.get(backupId));
            if (canFail) mockBackupStates.set(backupId, "FAILED");
            callback(null, { affectedRows: canFail ? 1 : 0 }); return;
        } else if (q.startsWith("update backup_jobs set state='cancelled'")) {
            mockBackupStates.set(Number(params[0]), "CANCELLED"); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set state = 'cancelled'")) {
            mockBackupStates.set(Number(params[0]), "CANCELLED"); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set state='running'")) {
            mockBackupStates.set(Number(params[0]), "RUNNING"); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set state='completed'")) {
            mockBackupStates.set(Number(params[1]), "COMPLETED"); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("update backup_jobs set state='failed'")) {
            mockBackupStates.set(Number(params[1]), "FAILED"); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("insert into chunks")) {
            for (const [chunkHash, chunkSize, storageRef] of params[0]) {
                if (!mockChunksByHash.has(chunkHash)) mockChunksByHash.set(chunkHash, { chunk_id: nextChunkId++, chunk_size: chunkSize, storage_ref: storageRef });
            }
            callback(null, { affectedRows: params[0].length }); return;
        } else if (q.startsWith("select chunk_id, chunk_hash from chunks")) {
            rows = params[0].filter((chunkHash) => mockChunksByHash.has(chunkHash)).map((chunkHash) => ({
                chunk_id: mockChunksByHash.get(chunkHash).chunk_id,
                chunk_hash: chunkHash
            }));
        } else if (q.startsWith("delete from version_chunks")) {
            mockVersionChunks.delete(Number(params[0])); callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("insert into version_chunks")) {
            mockVersionChunks.set(Number(params[0][0][0]), params[0]); callback(null, { affectedRows: params[0].length }); return;
        } else if (q.startsWith("select version_number from file_versions")) {
            rows = [{ version_number: 1 }];
        } else if (q.startsWith("select bj.backup_id")) {
            const id = Number(params[0]);
            if (id === 50) rows = [{ backup_id: id, user_id: 1, file_id: 10, version_id: 100, backup_type: "FULL", state: mockBackupStates.get(id), file_name: "restore.txt", idempotency_key: "backup-test-key", correlation_id: "test", created_at: new Date(), committed_at: null }];
            else if (backupRows.has(id)) rows = [{ ...backupRows.get(id), state: mockBackupStates.get(id), team_a_job_state: backupRows.get(id).team_a_job_state, file_name: "restore.txt", created_at: new Date(), committed_at: null }];
        } else if (q.includes("from backup_jobs bj") && q.startsWith("select bj.backup_id")) {
            if (Number(params[0]) === 50) rows = [{ backup_id: 50, user_id: 1, file_id: 10, state: "COMPLETED" }];
        } else if (q.startsWith("select rr.restore_id, rr.backup_id, rr.version_id, rr.user_id, rr.commit_status") && q.includes("rr.error_message")) {
            rows = [{ restore_id: 70, backup_id: 50, version_id: 100, user_id: 1, commit_status: "FAILED", error_message: "TEAM_B_MANIFEST_NOT_READY" }];
        } else if (q.includes("from restore_requests rr")) {
            if (Number(params[0]) === 70) rows = [{ restore_id: 70, backup_id: 50, version_id: 100, user_id: 1, commit_status: "PENDING", error_message: null, restored_object_key: null, correlation_id: "test", file_id: 10, backup_state: "COMPLETED", file_name: "restore.txt", source_path: "version-100", version_object_key: "version-100", checksum: require("node:crypto").createHash("sha256").update("restore bytes").digest("hex"), size_bytes: 13, version_state: "COMMITTED", duration_days: 30, age_days: 1 }];
        } else if (q.startsWith("select restored_object_key, commit_status")) {
            rows = [{ restored_object_key: "users/1/restores/70/restore.txt", commit_status: "COMPLETED" }];
        } else if (q.includes("from restore_requests where restore_id")) {
            const owners = { 70: 1, 80: 2 };
            if (owners[Number(params[0])]) rows = [{ user_id: owners[Number(params[0])] }];
        } else if (q.startsWith("update restore_requests")) {
            callback(null, { affectedRows: 1 }); return;
        } else if (q.startsWith("insert into files")) {
            fileInsertCalls += 1;
            if (failFileInsert) { callback(new Error("controlled insert failure")); return; }
            mockUploadRecord = { file_id: 91, user_id: Number(params[0]), file_name: params[3], object_key: params[4], upload_idempotency_key: params[5] };
            callback(null, { insertId: 91 }); return;
        } else if (q.startsWith("select f.file_id, f.file_name")) {
            if (mockUploadRecord && mockUploadRecord.user_id === Number(params[0]) && mockUploadRecord.upload_idempotency_key === params[1]) {
                rows = [{ ...mockUploadRecord, version_id: 101, checksum: mockUploadRecord.checksum }];
            }
        } else if (q.startsWith("insert into file_versions")) {
            if (mockUploadRecord) mockUploadRecord.checksum = params[1];
            callback(null, { insertId: 101 }); return;
        }
        callback(null, rows);
    }
};

const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
    if (request === "mysql2") return { createConnection: () => fakeDb };
    if (request === "@aws-sdk/client-s3") return { S3Client: MockS3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand };
    return originalLoad.call(this, request, parent, isMain);
};
const { app } = require("../server");
Module._load = originalLoad;
const nativeFetch = global.fetch;
global.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("http://team-a.mock/")) {
        const path = new URL(url).pathname;
        teamACalls.push({ method: init?.method || "GET", path, body: init?.body ? JSON.parse(init.body) : undefined, headers: init?.headers || {} });
        if (path === "/internal/v1/locks/acquire") {
            const leaseId = `lease-${teamACalls.length}`;
            return new Response(JSON.stringify({ data: { leaseId } }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (path === "/api/v1/backup/jobs" && init?.method === "POST") {
            if (failTeamASchedule === "timeout") throw new Error("mock timeout");
            if (failTeamASchedule === "unavailable") return new Response(JSON.stringify({ error: { code: "UNAVAILABLE", message: "mock unavailable" } }), { status: 503, headers: { "Content-Type": "application/json" } });
            const request = JSON.parse(init.body);
            teamAJobs.set(request.job_id, {
                jobId: request.job_id,
                backupId: request.backup_id,
                userId: request.user_id,
                fileId: request.file_id,
                backupType: request.backup_type,
                idempotencyKey: init.headers["Idempotency-Key"],
                state: "QUEUED"
            });
            return new Response(JSON.stringify({ data: { jobId: request.job_id } }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        const jobPath = path.match(/^\/api\/v1\/backup\/jobs\/([^/]+)$/);
        if (jobPath && (init?.method || "GET") === "GET") {
            const job = teamAJobs.get(decodeURIComponent(jobPath[1]));
            if (job) return new Response(JSON.stringify({ data: job }), { status: 200, headers: { "Content-Type": "application/json" } });
            return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Job not found" } }), { status: 404, headers: { "Content-Type": "application/json" } });
        }
        const terminalAction = path.match(/^\/api\/v1\/backup\/jobs\/([^/]+)\/(cancel|fail)$/);
        if (terminalAction) {
            const job = teamAJobs.get(decodeURIComponent(terminalAction[1]));
            if (job) job.state = terminalAction[2] === "cancel" ? "CANCELLED" : "FAILED";
            return new Response(JSON.stringify({ data: job || {} }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (path.startsWith("/internal/v1/locks/") && init?.method === "DELETE") {
            return new Response(JSON.stringify({ data: { status: "RELEASED" } }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "mock route not found" } }), { status: 404, headers: { "Content-Type": "application/json" } });
    }
    return nativeFetch(input, init);
};

let server;
let baseUrl;
test.before(async () => {
    server = app.listen(0);
    await new Promise(resolve => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise(resolve => server.close(resolve)));

function headers(userId = 1, role = "Employee") {
    return { Authorization: `Bearer ${testServiceSecret}`, "X-TeamC-User-Id": String(userId), "X-TeamC-Role": role };
}
async function get(path, h = headers()) { return fetch(`${baseUrl}${path}`, { headers: h }); }

test("protected routes reject missing and invalid credentials", async () => {
    assert.equal((await get("/api/v1/files", {})).status, 401);
    assert.equal((await get("/api/v1/files", { Authorization: `Bearer ${testServiceSecret}` })).status, 401);
    assert.equal((await get("/api/v1/files", { ...headers(), Authorization: "test-only-service-secret" })).status, 401);
    assert.equal((await get("/api/v1/files", { ...headers(), Authorization: "Bearer invalid-token-value" })).status, 401);
    assert.equal((await get("/api/v1/files", headers(999, "Employee"))).status, 401);
    assert.equal((await get("/api/v1/files", headers(7, "Employee"))).status, 403);
    assert.equal((await get("/api/v1/files", { ...headers(), "X-TeamC-User-Id": "1.0" })).status, 401);
    assert.equal((await get("/api/v1/files", headers(1, "Auditor"))).status, 403);
    assert.equal((await get("/api/v1/files", { ...headers(), "X-User-ID": "2" })).status, 200);
});

test("health and readiness are public and report dependency state", async () => {
    const health = await get("/health", {});
    assert.equal(health.status, 200);
    assert.equal((await health.json()).service, "team-c-metadata");

    const ready = await get("/ready", {});
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).status, "ready");

    failReadinessCheck = true;
    try {
        const notReady = await get("/ready", {});
        assert.equal(notReady.status, 503);
        assert.equal((await notReady.json()).checks.database, "unavailable");
    } finally {
        failReadinessCheck = false;
    }
});

test("employee file, version, backup, and restore ownership is enforced", async () => {
    assert.equal((await get("/api/v1/files/20/versions")).status, 403);
    assert.equal((await get("/api/v1/versions/200/chunks")).status, 403);
    assert.equal((await get("/api/v1/backups/60")).status, 403);
    assert.equal((await get("/restore/80")).status, 403);
    assert.equal((await get("/api/v1/files/10/versions")).status, 200);
    assert.equal((await get("/api/v1/backups/50")).status, 200);
    assert.equal((await get("/restore/70")).status, 200);
    const patchOther = await fetch(`${baseUrl}/api/v1/files/20`, { method: "PATCH", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ file_name: "changed.txt" }) });
    assert.equal(patchOther.status, 403);
    const deleteOther = await fetch(`${baseUrl}/api/v1/files/20`, { method: "DELETE", headers: headers() });
    assert.equal(deleteOther.status, 403);
    const cancelOther = await fetch(`${baseUrl}/api/v1/backups/60/cancel`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: "{}" });
    assert.equal(cancelOther.status, 403);
    const requestBackupOther = await fetch(`${baseUrl}/api/v1/backups`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ user_id: 1, file_id: 20, version_id: 200, backup_type: "FULL" }) });
    assert.equal(requestBackupOther.status, 403);
    const commitOther = await fetch(`${baseUrl}/internal/v1/restores/commit`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ restore_id: 80 }) });
    assert.equal(commitOther.status, 403);
});

test("restore history includes the reason when a restore failed", async () => {
    const response = await get("/api/v1/restores");
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.data[0].error_message, "TEAM_B_MANIFEST_NOT_READY");
});

test("auditor reads approved reporting and cannot write", async () => {
    assert.equal((await get("/api/v1/reports/storage", headers(3, "Auditor"))).status, 200);
    assert.equal((await get("/api/v1/audit", headers(3, "Auditor"))).status, 200);
    const response = await fetch(`${baseUrl}/api/v1/files/10`, { method: "PATCH", headers: { ...headers(3, "Auditor"), "Content-Type": "application/json" }, body: JSON.stringify({ file_name: "x" }) });
    assert.equal(response.status, 403);
    assert.equal((await get("/api/v1/reports/storage")).status, 403);
});

test("IT Admin may read cross-user backup and reports", async () => {
    assert.notEqual((await get("/api/v1/backups/60", headers(2, "IT Admin"))).status, 403);
    assert.equal((await get("/api/v1/reports/storage", headers(2, "IT Admin"))).status, 200);
    assert.equal((await get("/api/v1/reports/storage", headers(3, "Auditor"))).status, 200);
    assert.equal((await get("/api/v1/reports/storage", headers(1, "Employee"))).status, 403);
});

test("backup state cannot be manually fabricated and restore returns verified stored bytes", async () => {
    const backup = await fetch(`${baseUrl}/api/v1/backups/50/complete`, { method: "POST", headers: headers(2, "IT Admin") });
    assert.equal(backup.status, 409);
    assert.equal((await backup.json()).error.code, "WORKER_OWNED_STATE");
    const restore = await fetch(`${baseUrl}/internal/v1/restores/commit`, { method: "POST", headers: { ...headers(2, "IT Admin"), "Content-Type": "application/json" }, body: JSON.stringify({ restore_id: 70 }) });
    assert.equal(restore.status, 200, await restore.clone().text());
    assert.equal((await restore.json()).data.commit_status, "COMPLETED");
    const download = await fetch(`${baseUrl}/api/v1/restores/70/download`, { headers: headers(1) });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "restore bytes");
    assert.equal((await fetch(`${baseUrl}/api/v1/backups/0`, { headers: headers(2, "IT Admin") })).status, 400);
});

test("backup worker copies and verifies the version object before marking success", async () => {
    const response = await fetch(`${baseUrl}/api/v1/backups`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json", "Idempotency-Key": "backup-test-key-51" }, body: JSON.stringify({ user_id: 1, file_id: 10, version_id: 100, backup_type: "FULL" }) });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).data.state, "REQUESTED");
    const calls = teamACalls.slice();
    const lockCall = calls.findIndex(call => call.path === "/internal/v1/locks/acquire");
    const scheduleCall = calls.findIndex(call => call.path === "/api/v1/backup/jobs" && call.method === "POST");
    assert.ok(lockCall >= 0 && scheduleCall > lockCall);
    assert.equal(calls[scheduleCall].headers["Idempotency-Key"], "backup-test-key-51");
    assert.deepEqual(Object.keys(calls[scheduleCall].body).sort(), ["backup_id", "backup_type", "estimated_duration_ms", "file_id", "job_id", "preferred_window", "priority", "source_path", "user_id"].sort());
    const started = Date.now();
    while (mockBackupStates.get(51) !== "COMPLETED" && Date.now() - started < 1000) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(mockBackupStates.get(51), "COMPLETED");
    while ((!mockChunksByHash.size || !mockVersionChunks.has(100)) && Date.now() - started < 1000) await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(mockObjects.get("users/1/backups/51/100"), Buffer.from("restore bytes"));
    assert.equal(mockChunksByHash.size, 1);
    assert.equal(mockVersionChunks.get(100).length, 1);
    const status = await get("/api/v1/backups/51");
    assert.equal(status.status, 200);
    const statusBody = await status.json();
    assert.equal(statusBody.data.state, "COMPLETED");
    assert.equal(statusBody.data.team_a.state, "QUEUED");
    const duplicate = await fetch(`${baseUrl}/api/v1/backups`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json", "Idempotency-Key": "backup-test-key-51" }, body: JSON.stringify({ user_id: 1, file_id: 10, version_id: 100, backup_type: "FULL" }) });
    assert.equal(duplicate.status, 409);

    teamAJobs.get("backup-51").state = "FAILED";
    const failedTeamAStatus = await get("/api/v1/backups/51");
    const failedStatusBody = await failedTeamAStatus.json();
    assert.equal(failedStatusBody.data.state, "COMPLETED");
    assert.equal(failedStatusBody.data.team_a.state, "FAILED");
});

test("Team A scheduling failures are bounded, persisted, and release the acquired lock", async () => {
    failTeamASchedule = "unavailable";
    const unavailable = await fetch(`${baseUrl}/api/v1/backups`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json", "Idempotency-Key": "team-a-unavailable-001" }, body: JSON.stringify({ user_id: 1, file_id: 10, version_id: 100, backup_type: "FULL" }) });
    failTeamASchedule = null;
    assert.equal(unavailable.status, 502);
    const unavailableCalls = teamACalls.slice(-4);
    assert.ok(unavailableCalls.some(call => call.path === "/api/v1/backup/jobs/backup-52"));
    assert.ok(unavailableCalls.some(call => call.method === "DELETE" && call.path.startsWith("/internal/v1/locks/")));
    assert.equal(mockBackupStates.get(52), "FAILED");

    failTeamASchedule = "timeout";
    const timeout = await fetch(`${baseUrl}/api/v1/backups`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json", "Idempotency-Key": "team-a-timeout-001" }, body: JSON.stringify({ user_id: 1, file_id: 10, version_id: 100, backup_type: "FULL" }) });
    failTeamASchedule = null;
    assert.equal(timeout.status, 502);
    assert.equal(mockBackupStates.get(53), "FAILED");
    assert.ok(teamACalls.some(call => call.method === "DELETE" && call.path.startsWith("/internal/v1/locks/")));
});

test("backup cancellation is synchronized with Team A before Team C commits cancellation", async () => {
    mockBackupStates.set(54, "REQUESTED");
    backupRows.set(54, { backup_id: 54, user_id: 1, file_id: 10, version_id: 100, backup_type: "FULL", idempotency_key: "cancel-54", correlation_id: "cancel-correlation" });
    teamALeases.set(54, "lease-cancel-54");
    teamAJobs.set("backup-54", { jobId: "backup-54", backupId: "54", userId: "1", fileId: "10", backupType: "BACKUP", state: "QUEUED" });
    const response = await fetch(`${baseUrl}/api/v1/backups/54/cancel`, { method: "POST", headers: headers() });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.data.state, "CANCELLED");
    assert.equal(body.data.team_a.state, "CANCELLED");
    assert.equal(mockBackupStates.get(54), "CANCELLED");
    assert.ok(teamACalls.some(call => call.path === "/api/v1/backup/jobs/backup-54/cancel"));
});

test("upload uses authenticated identity and cleans object after DB insert failure", async () => {
    const form = new FormData();
    form.set("file", new Blob(["abc"]), "test.txt");
    form.set("file_name", "test.txt");
    form.set("user_id", "1");
    const before = s3Calls.length;
    const response = await fetch(`${baseUrl}/api/v1/files`, { method: "POST", headers: { ...headers(), "Idempotency-Key": "upload-test-key-001" }, body: form });
    assert.equal(response.status, 500);
    assert.equal(s3Calls.length - before, 2);
    assert.equal(s3Calls[before].constructor.name, "PutObjectCommand");
    assert.equal(s3Calls[before + 1].constructor.name, "DeleteObjectCommand");
    const insertsBeforeStorageFailure = fileInsertCalls;
    failPut = true;
    const storageFailed = new FormData();
    storageFailed.set("file", new Blob(["abc"]), "test.txt"); storageFailed.set("file_name", "test.txt"); storageFailed.set("user_id", "1");
    const storageResponse = await fetch(`${baseUrl}/api/v1/files`, { method: "POST", headers: { ...headers(), "Idempotency-Key": "upload-test-key-003" }, body: storageFailed });
    failPut = false;
    assert.equal(storageResponse.status, 502);
    assert.equal(fileInsertCalls, insertsBeforeStorageFailure);
    failFileInsert = false;
    const successfulForm = new FormData();
    successfulForm.set("file", new Blob(["actual bytes"]), "real.txt"); successfulForm.set("file_name", "real.txt"); successfulForm.set("user_id", "1");
    const successfulHeaders = { ...headers(), "Idempotency-Key": "upload-test-key-002" };
    const created = await fetch(`${baseUrl}/api/v1/files`, { method: "POST", headers: successfulHeaders, body: successfulForm });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).data.version_id, 101);
    const objectsAfterCreate = s3Calls.length;
    const retryForm = new FormData();
    retryForm.set("file", new Blob(["actual bytes"]), "real.txt"); retryForm.set("file_name", "real.txt"); retryForm.set("user_id", "1");
    const retry = await fetch(`${baseUrl}/api/v1/files`, { method: "POST", headers: successfulHeaders, body: retryForm });
    assert.equal(retry.status, 200);
    assert.equal(s3Calls.length, objectsAfterCreate);
    const mismatch = new FormData();
    mismatch.set("file", new Blob(["abc"]), "test.txt"); mismatch.set("file_name", "test.txt"); mismatch.set("user_id", "2");
    assert.equal((await fetch(`${baseUrl}/api/v1/files`, { method: "POST", headers: { ...headers(), "Idempotency-Key": "upload-test-key-004" }, body: mismatch })).status, 403);
    const empty = new FormData();
    empty.set("file", new Blob([""]), "empty.txt"); empty.set("file_name", "empty.txt"); empty.set("user_id", "1");
    assert.equal((await fetch(`${baseUrl}/api/v1/files`, { method: "POST", headers: { ...headers(), "Idempotency-Key": "upload-test-key-005" }, body: empty })).status, 400);
});

test("integration lookup requires service credential and returns minimum identity", async () => {
    assert.equal((await get("/api/v1/integration/users/1", {})).status, 401);
    const response = await get("/api/v1/integration/users/1", headers());
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { user_id: 1, role: "Employee" });
});

test("Team D login accepts service-only authentication and returns the mapped Team C identity", async () => {
    const response = await fetch(`${baseUrl}/api/v1/auth/verify-credentials`, {
        method: "POST",
        headers: { Authorization: `Bearer ${testServiceSecret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "employee", password: "CorrectPassword123" })
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { user_id: 1, username: "employee", role: "Employee", is_active: true });

    const wrongPassword = await fetch(`${baseUrl}/api/v1/auth/verify-credentials`, {
        method: "POST",
        headers: { Authorization: `Bearer ${testServiceSecret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "employee", password: "wrong-password" })
    });
    assert.equal(wrongPassword.status, 401);
    const missingServiceCredential = await fetch(`${baseUrl}/api/v1/auth/verify-credentials`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "employee", password: "CorrectPassword123" })
    });
    assert.equal(missingServiceCredential.status, 401);
});
