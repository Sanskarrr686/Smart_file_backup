const teamCClient = require("../clients/teamCClient");
const teamAClient = require("../clients/teamAClient");
const teamBClient = require("../clients/teamBClient");

function getPayload(response) {
  if (response && typeof response === "object" && response.data !== undefined) {
    return response.data;
  }
  return response;
}

function getCollection(response, propertyNames) {
  if (!response || response.upstream_unavailable) return null;
  const payload = getPayload(response);
  if (Array.isArray(payload)) return payload;

  for (const propertyName of propertyNames) {
    if (Array.isArray(payload?.[propertyName])) return payload[propertyName];
    if (Array.isArray(payload?.data?.[propertyName])) {
      return payload.data[propertyName];
    }
  }

  return null;
}

function normalizeVerificationResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }

  return {
    ...result,
    ...(result.expected_merkle_root !== undefined
      ? { expected_merkle_root: result.expected_merkle_root }
      : {}),
    ...(result.actual_merkle_root !== undefined || result.merkle_root !== undefined
      ? { actual_merkle_root: result.actual_merkle_root ?? result.merkle_root }
      : {}),
    ...(result.verified_chunk_count !== undefined ||
    result.verified_chunks !== undefined
      ? {
          verified_chunk_count:
            result.verified_chunk_count ??
            (Array.isArray(result.verified_chunks)
              ? result.verified_chunks.length
              : result.verified_chunks),
        }
      : {}),
    ...(result.corrupted_chunk_count !== undefined ||
    result.corrupted_chunks !== undefined
      ? {
          corrupted_chunk_count:
            result.corrupted_chunk_count ??
            (Array.isArray(result.corrupted_chunks)
              ? result.corrupted_chunks.length
              : result.corrupted_chunks),
        }
      : {}),
  };
}


// Team C's /reports/storage returns a LIST (one row per storage location).
// Collapse it into a single total so both the dashboard and reports can use it.
function aggregateStorageLocations(report) {
  if (!Array.isArray(report)) return report;
  const locations = report.filter((l) => l && typeof l === "object");
  const usedBytes = locations.reduce((sum, l) => sum + (Number(l.used_bytes) || 0), 0);
  const capacityGb = locations.reduce((sum, l) => sum + (Number(l.capacity_gb) || 0), 0);
  return {
    locations,
    used_bytes: usedBytes,
    capacity_bytes: capacityGb * 1024 ** 3,
  };
}

function normalizeStorageReport(response) {
  const report = aggregateStorageLocations(getPayload(response));
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    return { available: false };
  }

  const usedBytes = report.used_bytes ?? report.usedBytes;
  const capacityBytes =
    report.capacity_bytes ?? report.total_bytes ?? report.capacityBytes;
  const usedGb =
    typeof report.used_gb === "number"
      ? report.used_gb
      : typeof usedBytes === "number"
        ? usedBytes / (1024 ** 3)
        : undefined;
  const totalGb =
    typeof report.total_gb === "number"
      ? report.total_gb
      : typeof capacityBytes === "number"
        ? capacityBytes / (1024 ** 3)
        : undefined;

  return {
    ...report,
    ...(usedGb === undefined ? {} : { used_gb: usedGb }),
    ...(totalGb === undefined ? {} : { total_gb: totalGb }),
    available: usedGb !== undefined,
  };
}

async function getStorageReport(user, options = {}) {
  const report = await teamCClient.getStorageReport({
    user,
    correlationId: options.correlationId,
  });
  return normalizeStorageReport(report);
}

async function getBackupReport(user, options = {}) {
  const results = await Promise.allSettled([
    teamCClient.getBackups(user, {
      user,
      correlationId: options.correlationId,
    }),
    teamAClient.getQueue({ correlationId: options.correlationId }),
    teamAClient.getMetrics({ correlationId: options.correlationId }),
  ]);

  const [backupsRes, queueRes, metricsRes] = results;
  const backups =
    backupsRes.status === "fulfilled"
      ? getCollection(backupsRes.value, ["items", "backups"])
      : null;
  const queue =
    queueRes.status === "fulfilled"
      ? getCollection(queueRes.value, ["items", "jobs"])
      : null;
  const metrics =
    metricsRes.status === "fulfilled" ? getPayload(metricsRes.value) : null;

  return {
    available: backups !== null,
    backups_available: backups !== null,
    backup_history_reason:
      backupsRes.status === "fulfilled"
        ? backupsRes.value?.reason
        : "Team C backup history request failed.",
    total_backups: backups === null ? null : backups.length,
    completed:
      backups === null
        ? null
        : backups.filter((backup) =>
            ["COMPLETED", "COMMITTED"].includes(
              String(backup.state ?? backup.status).toUpperCase()
            )
          ).length,
    failed:
      backups === null
        ? null
        : backups.filter(
            (backup) =>
              String(backup.state ?? backup.status).toUpperCase() === "FAILED"
          ).length,
    queued:
      queue === null
        ? null
        : queue.filter(
            (job) => String(job.state).toUpperCase() === "QUEUED"
          ).length,
    running:
      queue === null
        ? null
        : queue.filter(
            (job) => String(job.state).toUpperCase() === "RUNNING"
          ).length,
    scheduler_metrics: metrics ?? { available: false },
    backups: backups === null ? [] : backups,
    recent_backups: backups === null ? [] : backups.slice(-10).reverse(),
  };
}

async function getIntegrityReport(user, options = {}) {
  const backups = await teamCClient.getBackups(user, {
    user,
    correlationId: options.correlationId,
  });
  const backupItems = getCollection(backups, ["items", "backups"]);

  if (backupItems === null) {
    return {
      available: false,
      reason:
        backups?.reason ||
        "Team C backup history is unavailable, so backup integrity results cannot be correlated.",
      deduplication_results: [],
      verification_results: [],
    };
  }

  const completedBackups = backupItems.filter((backup) =>
    ["COMPLETED", "COMMITTED"].includes(
      String(backup.state ?? backup.status).toUpperCase()
    )
  );

  const checks = await Promise.all(
    completedBackups.map(async (backup) => {
      const [dedup] = await Promise.allSettled([
        teamBClient.getDedupResult(backup, {
          correlationId: options.correlationId,
        }),
      ]);
      const dedupResult =
        dedup.status === "fulfilled" ? dedup.value : { available: false };
      let verification = null;
      if (teamBClient.hasStoredManifest(dedupResult, backup.backup_id)) {
        try {
          verification = await teamBClient.getStoredVerification(
            backup.backup_id,
            { correlationId: options.correlationId }
          );
          if (!verification) {
            verification = await teamBClient.getVerification(
              backup.backup_id,
              { correlationId: options.correlationId }
            );
          }
          verification = normalizeVerificationResult(verification);
        } catch (error) {
          verification = {
            available: false,
            reason: error.message || "Team B verification is unavailable.",
          };
        }
      }

      return {
        backup_id: backup.backup_id,
        file_id: backup.file_id,
        file_name: backup.file_name,
        version_id: backup.version_id,
        created_at: backup.created_at ?? backup.committed_at,
        dedup: dedupResult,
        verification: verification || { available: false },
      };
    })
  );

  return {
    available: true,
    backup_manifest_results: completedBackups.map((backup) => ({
      backup_id: backup.backup_id,
      file_id: backup.file_id,
      file_name: backup.file_name,
      version_id: backup.version_id,
      state: backup.state ?? backup.status,
      manifest_status: backup.team_b_manifest_status ?? "NOT_REQUESTED",
      dedup_result_id: backup.team_b_dedup_result_id,
      merkle_root: backup.team_b_merkle_root,
      created_at: backup.created_at ?? backup.committed_at,
    })),
    deduplication_results: checks
      .filter((check) => check.dedup && check.dedup.available !== false)
      .map((check) => ({ backup_id: check.backup_id, ...check.dedup })),
    verification_results: checks
      .filter(
        (check) =>
          check.verification && check.verification.available !== false
      )
      .map((check) => ({
        backup_id: check.backup_id,
        file_id: check.file_id,
        file_name: check.file_name,
        version_id: check.version_id,
        created_at: check.created_at,
        ...check.verification,
      })),
    verification_errors: checks
      .filter(
        (check) =>
          check.verification?.available === false &&
          check.verification.reason
      )
      .map((check) => ({
        backup_id: check.backup_id,
        reason: check.verification.reason,
      })),
    pending_backups: backupItems
      .filter((backup) => !completedBackups.includes(backup))
      .map((backup) => ({
        backup_id: backup.backup_id,
        state: backup.state ?? backup.status,
        manifest_status: backup.team_b_manifest_status ?? "NOT_REQUESTED",
      })),
  };
}

module.exports = {
  getStorageReport,
  getBackupReport,
  getIntegrityReport,
};
