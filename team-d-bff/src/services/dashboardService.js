
const teamAClient = require("../clients/teamAClient");
const teamBClient = require("../clients/teamBClient");
const teamCClient = require("../clients/teamCClient");

function getPayload(response) {
  // Support APIs that return either { data: {...} } or {...}.
  if (response && response.data && typeof response.data === "object") {
    return response.data;
  }
  return response || {};
}

function getCollection(response, propertyNames) {
  if (
    !response ||
    typeof response !== "object" ||
    response.upstream_unavailable === true
  ) {
    return null;
  }

  const payload = getPayload(response);
  if (Array.isArray(payload)) return payload;

  for (const propertyName of propertyNames) {
    if (Array.isArray(payload[propertyName])) {
      return payload[propertyName];
    }
  }

  for (const propertyName of propertyNames) {
    if (Array.isArray(payload.data?.[propertyName])) {
      return payload.data[propertyName];
    }
  }

  return null;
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
  if (!response || typeof response !== "object") return null;
  const report = aggregateStorageLocations(getPayload(response));
  const usedBytes = report.used_bytes ?? report.usedBytes;
  const capacityBytes =
    report.capacity_bytes ?? report.total_bytes ?? report.capacityBytes;

  return {
    ...report,
    available:
      (typeof usedBytes === "number" && Number.isFinite(usedBytes)) ||
      (typeof report.used_gb === "number" &&
        Number.isFinite(report.used_gb)),
    used_gb:
      typeof report.used_gb === "number"
        ? report.used_gb
        : typeof usedBytes === "number"
          ? usedBytes / (1024 ** 3)
          : undefined,
    total_gb:
      typeof report.total_gb === "number"
        ? report.total_gb
        : typeof capacityBytes === "number"
          ? capacityBytes / (1024 ** 3)
          : undefined,
  };
}

async function getDashboard(user, options = {}) {
  const teamCOptions = {
    user,
    correlationId: options.correlationId,
  };

  const results = await Promise.allSettled([
    teamAClient.getQueue({ correlationId: options.correlationId }),
    teamAClient.getMetrics({ correlationId: options.correlationId }),
    teamCClient.getBackups(user, teamCOptions),
    teamCClient.getStorageReport(teamCOptions),
    teamCClient.getFiles(user, teamCOptions),
    teamCClient.getRestores(user, teamCOptions),
  ]);

  const [
    queueRes,
    metricsRes,
    backupsRes,
    storageRes,
    filesRes,
    restoresRes,
  ] = results;

 
  const rawQueue =
    queueRes.status === "fulfilled"
      ? getCollection(queueRes.value, ["items", "jobs"])
      : null;

  const queue = Array.isArray(rawQueue)
    ? rawQueue.filter((job) => job && typeof job === "object").map((job) => ({
        ...job,
        job_id: job.job_id ?? job.jobId ?? "—",
        file_id: job.file_id ?? job.fileId ?? "—",
        file_name:
          job.file_name ?? job.fileName ?? job.file_id ?? job.fileId ?? "—",
        preferred_window:
          job.preferred_window ?? job.preferredWindow ?? "ANY",
        estimated_duration_ms:
          job.estimated_duration_ms ?? job.estimatedDurationMs ?? null,
        remaining_duration_ms:
          job.remaining_duration_ms ?? job.remainingDurationMs ?? null,
        started_at: job.started_at ?? job.startedAt ?? null,
        completed_at: job.completed_at ?? job.completedAt ?? null,
      }))
    : null;

  const schedulerMetrics =
    metricsRes.status === "fulfilled"
      ? getPayload(metricsRes.value)
      : null;

  const backups =
    backupsRes.status === "fulfilled"
      ? getCollection(backupsRes.value, ["items", "backups"])
      : null;

  const storageReport =
    storageRes.status === "fulfilled"
      ? normalizeStorageReport(storageRes.value)
      : null;

  const files =
    filesRes.status === "fulfilled"
      ? getCollection(filesRes.value, ["items", "files"])
      : null;

  const restores =
    restoresRes.status === "fulfilled"
      ? getCollection(restoresRes.value, ["items", "restores"])
      : null;


  // Build chunk counts from this user's completed backups.
  const completedBackups = Array.isArray(backups)
    ? backups.filter((backup) =>
        ["COMMITTED", "COMPLETED"].includes(
          String(backup.state ?? backup.status).toUpperCase()
        )
      )
    : [];
  const perBackupDedup = await Promise.all(
    completedBackups.map(async (backup) => {
      try {
        const result = await teamBClient.getDedupResult(backup, {
          correlationId: options.correlationId,
        });
        return result && result.available !== false ? result : null;
      } catch {
        return null;
      }
    })
  );
  const userDedupResults = perBackupDedup.filter(Boolean);
  const scopedUniqueChunks = userDedupResults.reduce(
    (sum, result) => sum + (Number(result.unique_chunks) || 0),
    0
  );
  const scopedDuplicateChunks = userDedupResults.reduce(
    (sum, result) => sum + (Number(result.duplicate_chunks) || 0),
    0
  );
  const scopedTotalChunks = userDedupResults.reduce(
    (sum, result) => sum + (Number(result.total_chunks) ||
      (Number(result.unique_chunks) || 0) + (Number(result.duplicate_chunks) || 0)),
    0
  );

  // A zero is a real value, not the same as unavailable.
  const uniqueChunks = userDedupResults.length ? scopedUniqueChunks : undefined;
  const duplicateChunks = userDedupResults.length ? scopedDuplicateChunks : undefined;
  const totalChunks = userDedupResults.length ? scopedTotalChunks : undefined;
  const scopedSavingsRatio = scopedTotalChunks > 0
    ? scopedDuplicateChunks / scopedTotalChunks
    : undefined;
  const reportSavingsRatio = userDedupResults.length ? scopedSavingsRatio : undefined;
  const teamBAvailable = [
    uniqueChunks,
    duplicateChunks,
    totalChunks,
  ].some((value) => typeof value === "number" && Number.isFinite(value));

  const dedupSummary = teamBAvailable
    ? {
      available: true,
      savings_ratio: reportSavingsRatio,
      unique_chunks: uniqueChunks,
      duplicate_chunks: duplicateChunks,
      total_chunks: totalChunks,
      manifest_count: userDedupResults.length,
      source: "Team B API",
    }
    : { available: false };

  let completedCount = 0;
  let lastSuccessful = null;
  let totalBackups;

  if (backups !== null) {
    const completed = backups.filter(
      (b) => b.state === "COMMITTED" || b.state === "COMPLETED"
    );
    totalBackups = backups.length;
    completedCount = completed.length;
    if (completed.length) {
      const mostRecent = completed.reduce((latest, backup) => {
        const latestTime = Date.parse(
          latest.created_at ?? latest.date ?? latest.completed_at ?? ""
        );
        const backupTime = Date.parse(
          backup.created_at ?? backup.date ?? backup.completed_at ?? ""
        );
        return backupTime > latestTime ? backup : latest;
      });
      lastSuccessful =
        mostRecent.completed_at ?? mostRecent.created_at ?? mostRecent.date ?? null;
    }
  }

  return {
    stats: {
      total_backups:
        backups !== null ? totalBackups : { available: false },
      completed_backups:
        backups !== null ? completedCount : { available: false },
      
active_jobs: Array.isArray(queue)
  ? queue.filter((job) =>
      ["QUEUED", "PENDING", "RUNNING", "RETRYING"].includes(
        String(job.state || "").toUpperCase()
      )
    ).length
  : { available: false },

      total_files: Array.isArray(files)
        ? files.length
        : { available: false },
      total_restores: Array.isArray(restores)
        ? restores.length
        : { available: false },
      storage_used_gb:
        storageReport &&
          typeof storageReport.used_gb === "number"
          ? storageReport.used_gb
          : { available: false },
      last_successful_backup:
        backups !== null ? lastSuccessful : { available: false },
    },

    team_a: {
      available:
        queueRes.status === "fulfilled" &&
        metricsRes.status === "fulfilled",
      queue: queue !== null ? queue : [],
      metrics:
        schedulerMetrics !== null
          ? schedulerMetrics
          : { available: false },
    },

    team_b: {
      deduplication_summary: dedupSummary,
    },

    team_c: {
      // Employees are not allowed to read the system-wide storage report, so only files matter for them.
      available:
        files !== null &&
        (user.role === "Employee" || storageReport?.available === true),
      backups_available: backups !== null,
      restores_available: restores !== null,
      storage_chart:
        storageReport !== null
          ? storageReport
          : { available: false },
      recent_activity: Array.isArray(backups)
        ? backups.slice(-5).reverse()
        : [],
    },

    generated_at: new Date().toISOString(),
  };
}

module.exports = {
  getDashboard,
};
