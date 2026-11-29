// src/services/restoreService.js

const teamCClient = require("../clients/teamCClient");
const storageClient = require("../storage/storageClient");
const config = require("../config/env");
const db = require("../utils/db");
const sseManager = require("../utils/sse");
const identityAdapter = require("../utils/identityAdapter");
const auditService = require("./auditService");
const notificationService = require("./notificationService");

async function processRestoreRetrieval(restoreRecord, targetVersion, file, user) {
  const bucket = (file && file.storage_bucket) || config.storage.bucket || "backup-files";
  const key = (targetVersion && (targetVersion.storage_key || targetVersion.object_key)) ||
              (file && (file.storage_key || file.object_key)) ||
              `files/${file ? file.name : "file"}`;

  await auditService.recordEvent({
    actor: user.username || user.name || "user",
    role: user.role,
    action: "RESTORE_STARTED",
    resource: String(restoreRecord.restore_id),
  }).catch(() => {});

  let objectData = null;
  let attempts = 0;
  let lastError = null;

  while (attempts < 3) {
    attempts++;
    try {
      objectData = await storageClient.getObject({ bucket, key });
      if (objectData) break;
    } catch (err) {
      lastError = err;
      if (attempts < 3) {
        await new Promise((resolve) => setTimeout(resolve, 50 * attempts));
      }
    }
  }

  if (objectData) {
    let downloadUrl = "";
    try {
      downloadUrl = await storageClient.getSignedUrl({ bucket, key, expiresInSeconds: 3600 });
    } catch (e) {
      downloadUrl = `http://localhost:9000/${bucket}/${key}?X-Amz-Expires=3600&mockToken=default`;
    }

    restoreRecord.state = "COMPLETED";
    restoreRecord.download_url = downloadUrl;
    restoreRecord.expires_at = new Date(Date.now() + 3600 * 1000).toISOString();
    db.save();

    sseManager.broadcast({ type: "restore_updated", data: restoreRecord });

    await auditService.recordEvent({
      actor: user.username || user.name || "user",
      role: user.role,
      action: "RESTORE_COMPLETED",
      resource: String(restoreRecord.restore_id),
    }).catch(() => {});

    await notificationService.createNotification({
      title: "Restore Completed",
      message: `Restore '${restoreRecord.restore_id}' ready for download.`,
      type: "success",
      user_id: user.user_id,
    }).catch(() => {});
  } else {
    restoreRecord.state = "FAILED";
    restoreRecord.error_message = lastError ? lastError.message : "Storage retrieval failed after 3 attempts";
    db.save();

    sseManager.broadcast({ type: "restore_updated", data: restoreRecord });

    await auditService.recordEvent({
      actor: user.username || user.name || "user",
      role: user.role,
      action: "RESTORE_FAILED",
      resource: String(restoreRecord.restore_id),
    }).catch(() => {});

    await notificationService.createNotification({
      title: "Restore Failed",
      message: `Restore '${restoreRecord.restore_id}' failed to retrieve file bytes.`,
      type: "error",
      user_id: user.user_id,
    }).catch(() => {});
  }

  return restoreRecord;
}


// Team C reports restore progress as `commit_status`; the UI reads `state`.
// A COMPLETED real restore is downloadable through the BFF proxy route.
function normalizeRestore(restore) {
  if (!restore || typeof restore !== "object") return restore;
  const state = restore.state || restore.commit_status || restore.status;
  const normalized = { ...restore, state };
  if (config.teamC.mode !== "mock" && String(state).toUpperCase() === "COMPLETED") {
    normalized.download_url = `/api/v1/ui/restores/${encodeURIComponent(restore.restore_id)}/download`;
  }
  return normalized;
}

async function commitRealRestore(restoreId, requestOptions) {
  try {
    const committed = await teamCClient.commitRestore(restoreId, requestOptions);
    return committed || {};
  } catch (err) {
    // Keep the restore record visible as FAILED/PENDING in Team C instead of hiding the error.
    console.error(`[restore] Team C commit failed for restore ${restoreId}: ${err.message}`);
    return { commit_status: "FAILED", error_message: err.message };
  }
}

async function listRestores(user, options = {}) {
  const result = await teamCClient.getRestores(user, {
    ...options,
    correlationId: options.correlationId,
  });
  if (result?.upstream_unavailable) return result;

  let items = Array.isArray(result)
    ? result
    : Array.isArray(result?.items)
      ? result.items
      : [];

  if (items.some((restore) => restore.backup_id == null)) {
    const backupResult = await teamCClient.getBackups(user, {
      user,
      userId: user.user_id,
      role: user.role,
      correlationId: options.correlationId,
    }).catch(() => null);
    const backups = Array.isArray(backupResult)
      ? backupResult
      : Array.isArray(backupResult?.items)
        ? backupResult.items
        : [];
    items = items.map((restore) => {
      if (restore.backup_id != null) return restore;
      const candidates = backups.filter((backup) =>
        String(backup.file_id) === String(restore.file_id) &&
        String(backup.version_id) === String(restore.version_id) &&
        ["COMPLETED", "COMMITTED"].includes(
          String(backup.state ?? backup.status).toUpperCase()
        )
      );
      return candidates.length === 1
        ? { ...restore, backup_id: candidates[0].backup_id }
        : restore;
    });
  }

  // Employees can see only their own restore records.
  if (user.role === "Employee") {
    items = items.filter((restore) =>
      identityAdapter.matchesUser(
        restore.user_id || restore.owner_id,
        user
      )
    );
  }

  return {
    ...(result && !Array.isArray(result) ? result : {}),
    items: items.map(normalizeRestore),
    source: config.teamC.mode === "mock" ? "Team C mock data" : "Team C",
    authoritative: true,
  };
}

async function getRestoreById(restoreId, user) {
  if (!restoreId) {
    const err = new Error("Restore ID is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const userId =
    config.teamC.mode === "mock"
      ? user.user_id
      : identityAdapter.getRequiredTeamCUserId(user);
  const restore = await teamCClient.getRestore(restoreId, {
    user,
    userId,
    role: user.role,
  });
  if (!restore) {
    const err = new Error(`Restore operation '${restoreId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  if (user.role === "Employee" && !identityAdapter.matchesUser(restore.user_id || restore.owner_id, user)) {
    const err = new Error("You do not have permission to view this restore operation.");
    err.status = 403;
    err.code = "FORBIDDEN";
    throw err;
  }

  return normalizeRestore(restore);
}


async function createRestore(fileId, versionId, user, options = {}) {
  if (!fileId || !versionId) {
    const err = new Error("fileId and versionId are required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const requestOptions = {
    ...options,
    user,
    userId:
      config.teamC.mode === "mock"
        ? user.user_id
        : identityAdapter.getRequiredTeamCUserId(user),
    role: user.role,
    correlationId: options.correlationId,
  };

  const file = await teamCClient.getFile(fileId, requestOptions);

  if (!file) {
    const err = new Error(`File '${fileId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  if (
    user.role === "Employee" &&
    !identityAdapter.matchesUser(file.owner_id || file.user_id, user)
  ) {
    const err = new Error("You do not have permission to restore this file.");
    err.status = 403;
    err.code = "FORBIDDEN";
    throw err;
  }

  const versionsRes = await teamCClient.getFileVersions(
    fileId,
    requestOptions
  );

  const versions = Array.isArray(versionsRes)
    ? versionsRes
    : versionsRes?.versions || versionsRes?.items || [];

  const targetVersion = versions.find(
    (v) => String(v.version_id) === String(versionId)
  );

  if (!targetVersion) {
    const err = new Error(
      `Version '${versionId}' not found for file '${fileId}'.`
    );
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  // Mock mode keeps its existing file/version-based behavior.
  if (config.teamC.mode === "mock") {
    const backupResult = await teamCClient.getBackups(user, {
      correlationId: options.correlationId,
    });
    const backupItems = Array.isArray(backupResult)
      ? backupResult
      : backupResult?.items || [];
    const completedBackup = backupItems.find(
      (backup) =>
        String(backup.file_id) === String(fileId) &&
        (!backup.version_id ||
          String(backup.version_id) === String(versionId)) &&
        ["COMPLETED", "COMMITTED"].includes(
          String(backup.state ?? backup.status).toUpperCase()
        )
    );

    if (!completedBackup) {
      const err = new Error(
        "A completed backup for this file version is required before restoring."
      );
      err.status = 409;
      err.code = "BACKUP_REQUIRED";
      throw err;
    }

    const restoreOp = await teamCClient.createRestore(
      {
        backup_id: completedBackup.backup_id,
        file_id: file.file_id || fileId,
        version_id: versionId,
      },
      requestOptions
    );

    return processRestoreRetrieval(
      restoreOp,
      targetVersion,
      file,
      user
    );
  }

  // Real Team C restores must reference a completed backup.
  const backupsResult = await teamCClient.getBackups(
    user,
    requestOptions
  );

  if (backupsResult?.upstream_unavailable) {
    const err = new Error(backupsResult.reason);
    err.status = backupsResult.status || 501;
    err.code = backupsResult.code || "ENDPOINT_NOT_SUPPORTED";
    throw err;
  }

  const backups = Array.isArray(backupsResult)
    ? backupsResult
    : backupsResult?.items || [];

  const completedBackup = backups.find(
    (backup) =>
      String(backup.file_id) === String(fileId) &&
      String(backup.version_id) === String(versionId) &&
      ["COMPLETED", "COMMITTED"].includes(
        String(backup.state || backup.status).toUpperCase()
      )
  );

  if (!completedBackup) {
    const err = new Error(
      "A completed backup for this file version is required before restoring."
    );
    err.status = 409;
    err.code = "BACKUP_REQUIRED";
    throw err;
  }

  const restoreOp = await teamCClient.createRestore(
    {
      backup_id: completedBackup.backup_id,
      version_id: versionId,
    },
    {
      ...requestOptions,
      idempotencyKey:
        options.idempotencyKey ||
        `restore:${user.user_id}:${completedBackup.backup_id}:${versionId}`,
    }
  );

  // Team C owns the restore workflow. Creating the request only records it as
  // PENDING; the commit call makes Team C verify the version bytes, write the
  // restored object and mark the restore COMPLETED (or FAILED with a reason).
  const committed = await commitRealRestore(restoreOp.restore_id, requestOptions);
  return normalizeRestore({ ...restoreOp, ...committed });
}


async function retryRestore(restoreId, user) {
  if (config.teamC.mode !== "mock") {
    const current = await getRestoreById(restoreId, user);
    const committed = await commitRealRestore(restoreId, {
      user,
      userId: identityAdapter.getRequiredTeamCUserId(user),
      role: user.role,
    });
    return normalizeRestore({ ...current, ...committed });
  }

  const restoreRecord = await getRestoreById(restoreId, user);
  const file = await teamCClient.getFile(restoreRecord.file_id, {
    user,
    userId: user.user_id,
    role: user.role,
  });
  const versionsRes = await teamCClient.getFileVersions(restoreRecord.file_id, {
    user,
    userId: user.user_id,
    role: user.role,
  });
  const versions = Array.isArray(versionsRes) ? versionsRes : (versionsRes?.versions || []);
  const targetVersion = versions.find((v) => String(v.version_id) === String(restoreRecord.version_id));

  restoreRecord.state = "PENDING";
  db.save();

  return processRestoreRetrieval(restoreRecord, targetVersion, file, user);
}

async function downloadRestore(restoreId, user, options = {}) {
  // Ownership / role check (throws 403/404 as appropriate), then proxy bytes from Team C.
  await getRestoreById(restoreId, user);
  return teamCClient.downloadRestore(restoreId, {
    user,
    userId: identityAdapter.getRequiredTeamCUserId(user),
    role: user.role,
    correlationId: options.correlationId,
  });
}

module.exports = {
  downloadRestore,
  listRestores,
  getRestoreById,
  createRestore,
  retryRestore,
};
