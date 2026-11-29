// src/services/backupService.js

const teamCClient = require("../clients/teamCClient");
const teamBClient = require("../clients/teamBClient");
const config = require("../config/env");
const db = require("../utils/db");
const sseManager = require("../utils/sse");
const identityAdapter = require("../utils/identityAdapter");
const auditService = require("./auditService");
const notificationService = require("./notificationService");

// Idempotency memory store mapping key -> response payload
const idempotencyStore = new Map();

function getVersionItems(response) {
  if (Array.isArray(response)) return response;

  const candidates = [
    response?.versions,
    response?.items,
    response?.data?.versions,
    response?.data?.items,
  ];
  const items = candidates.find(Array.isArray);

  if (items) return items;

  const err = new Error("Team C returned an invalid file-version response.");
  err.status = 502;
  err.code = "UPSTREAM_INVALID_RESPONSE";
  throw err;
}

function triggerBackupProgression(backup, user) {
  const timer1 = setTimeout(() => {
    backup.state = "RUNNING";
    db.save();
    sseManager.broadcast({ type: "backup_updated", data: backup });

    const timer2 = setTimeout(async () => {
      const isFailed = Math.random() < 0.1;
      backup.state = isFailed ? "FAILED" : "COMPLETED";
      db.save();

      sseManager.broadcast({ type: "backup_updated", data: backup });

      await auditService.recordEvent({
        actor: user.username || user.name || "user",
        role: user.role,
        action: isFailed ? "BACKUP_FAILED" : "BACKUP_COMPLETED",
        resource: String(backup.backup_id),
      }).catch(() => { });

      await notificationService.createNotification({
        title: isFailed ? "Backup Failed" : "Backup Completed",
        message: `Backup for '${backup.file_name}' ${isFailed ? "failed during execution." : "completed successfully."}`,
        type: isFailed ? "error" : "success",
        user_id: user.user_id,
      }).catch(() => { });
    }, 1200);

    if (timer2.unref) timer2.unref();
  }, 400);

  if (timer1.unref) timer1.unref();
}

async function listBackups(user, options = {}) {
  const res = await teamCClient.getBackups(user, {
    ...options,
    correlationId: options.correlationId,
  });
  if (res && res.upstream_unavailable) {
    return res;
  }

  let items = Array.isArray(res) ? res : (res?.items || []);

  if (user.role === "Employee") {
    items = items.filter((b) => identityAdapter.matchesUser(b.user_id || b.owner_id, user));
  }

  return { ...(res && !Array.isArray(res) ? res : {}), items };
}

async function getBackupById(backupId, user, options = {}) {
  if (!backupId) {
    const err = new Error("Backup ID is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const userId =
    config.teamC.mode === "mock"
      ? user.user_id
      : identityAdapter.getRequiredTeamCUserId(user);
  const backup = await teamCClient.getBackup(backupId, {
    user,
    userId,
    role: user.role,
    correlationId: options.correlationId,
  });
  if (!backup) {
    const err = new Error(`Backup '${backupId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  if (user.role === "Employee" && !identityAdapter.matchesUser(backup.user_id || backup.owner_id, user)) {
    const err = new Error("You do not have permission to view this backup.");
    err.status = 403;
    err.code = "FORBIDDEN";
    throw err;
  }

  // Only query verification after a persisted Team B result identifies this backup.
  let dedup = null;
  let verification = null;
  try {
    dedup = await teamBClient.getDedupResult(backup, {
      correlationId: options.correlationId,
    });
    if (teamBClient.hasStoredManifest(dedup, backupId)) {
      verification = await teamBClient.getVerification(backupId, {
        correlationId: options.correlationId,
      });
    }
  } catch (e) {
    // Upstream failure from Team B should not break backup details retrieval
  }

  return {
    ...backup,
    dedup_info: dedup || { available: false },
    verification_info: verification || { available: false },
  };
}

async function createBackup(
  { file_id, file_name, version_id, user },
  idempotencyKey,
  options = {}
) {
  if (!idempotencyKey) {
    const err = new Error("Idempotency-Key header is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (!file_id) {
    const err = new Error("file_id is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const cacheKey = `${user.user_id}:${idempotencyKey}:${file_id}`;

  if (idempotencyStore.has(cacheKey)) {
    return { data: idempotencyStore.get(cacheKey), cached: true };
  }

  // Check file validity and ownership
  const file = await teamCClient.getFile(file_id, {
    user,
    correlationId: options?.correlationId,
  });
  if (!file) {
    const err = new Error(`File '${file_id}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  if (user.role === "Employee" && !identityAdapter.matchesUser(file.owner_id || file.user_id, user)) {
    const err = new Error("You do not have permission to backup this file.");
    err.status = 403;
    err.code = "FORBIDDEN";
    throw err;
  }

  const teamCUserId = config.teamC.mode === "mock"
    ? user.user_id
    : identityAdapter.getRequiredTeamCUserId(user);

  const versionsRes = await teamCClient.getFileVersions(file_id, {
    user,
    correlationId: options.correlationId,
  });

  const versions = getVersionItems(versionsRes).filter(
    (version) => version && typeof version === "object"
  );

  const version = version_id
    ? versions.find(
      (v) => String(v.version_id) === String(version_id)
    )
    : versions.find(
      (v) => String(v.state).toUpperCase() === "CURRENT"
    ) || versions[0];

  if (!version) {
    const err = new Error(
      version_id
        ? `Version '${version_id}' not found for file '${file_id}'.`
        : "No valid file version is available for backup."
    );
    err.status = version_id ? 404 : 400;
    err.code = version_id ? "NOT_FOUND" : "INVALID_VERSION";
    throw err;
  }

  const newBackup = await teamCClient.createBackup(
    {
      user_id: teamCUserId,
      file_id: file.file_id || file_id,
      version_id: version.version_id,
      backup_type: "FULL",
    },
    {
      user,
      userId: teamCUserId,
      role: user.role,
      correlationId: options.correlationId,
      idempotencyKey,
    }
  );

  idempotencyStore.set(cacheKey, newBackup);

  await auditService.recordEvent({
    actor: user.username || user.name || "user",
    role: user.role,
    action: "BACKUP_STARTED",
    resource: String(newBackup.backup_id),
  }).catch(() => { });

  if (
    config.teamC.mode === "mock" &&
    config.teamA.mode === "mock"
  ) {
    triggerBackupProgression(newBackup, user);
  }

  return { data: newBackup, cached: false };
}

module.exports = {
  listBackups,
  getBackupById,
  createBackup,
  idempotencyStore,
};
