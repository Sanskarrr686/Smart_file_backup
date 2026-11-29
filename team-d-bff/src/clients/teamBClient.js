// src/clients/teamBClient.js

const config = require("../config/env");
const { request } = require("./httpClient");
const { dedupResults, verification } = require("../mocks/teamB");

const INTEGRITY_VERIFY_TIMEOUT_MS = 120000;

function unwrapResponse(response) {
  if (
    response &&
    typeof response === "object" &&
    response.data &&
    typeof response.data === "object"
  ) {
    return response.data;
  }
  return response;
}

async function getDedupResult(backupIdOrObject, options = {}) {
  if (config.teamB.mode === "mock") {
    const backupId = typeof backupIdOrObject === "object" ? backupIdOrObject.backup_id : backupIdOrObject;
    return dedupResults[backupId] || null;
  }

  let resultId = null;
  let backupId = null;
  if (typeof backupIdOrObject === "object" && backupIdOrObject !== null) {
    backupId = backupIdOrObject.backup_id;
    resultId =
      backupIdOrObject.dedup_result_id ||
      backupIdOrObject.team_b_dedup_result_id ||
      backupIdOrObject.result_id;
  } else if (typeof backupIdOrObject === "string") {
    if (backupIdOrObject.startsWith("ded_")) {
      resultId = backupIdOrObject;
    }
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  if (!resultId && backupId !== undefined && backupId !== null) {
    try {
      const response = await request(
        `${config.teamB.baseUrl}/api/v1/dedup/backup/${encodeURIComponent(backupId)}`,
        { headers }
      );
      return unwrapResponse(response);
    } catch {
      return { available: false };
    }
  }
  if (!resultId) return { available: false };

  try {
    const response = await request(`${config.teamB.baseUrl}/api/v1/dedup/${encodeURIComponent(resultId)}`, { headers });
    return unwrapResponse(response);
  } catch (err) {
    return { available: false };
  }
}

async function getStoredVerification(backupId, options = {}) {
  if (config.teamB.mode === "mock") {
    return verification[backupId] || null;
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  try {
    const response = await request(
      `${config.teamB.baseUrl}/api/v1/integrity/${encodeURIComponent(backupId)}`,
      { headers }
    );
    return unwrapResponse(response);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

async function getVerification(backupId, options = {}) {
  if (config.teamB.mode === "mock") {
    return verification[backupId] || null;
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  const response = await request(`${config.teamB.baseUrl}/api/v1/integrity/verify`, {
    method: "POST",
    headers,
    body: JSON.stringify({ backup_id: String(backupId) }),
    timeout: options.timeout ?? INTEGRITY_VERIFY_TIMEOUT_MS,
  });
  return unwrapResponse(response);
}

function hasStoredManifest(dedupResult, backupId) {
  return Boolean(
    dedupResult &&
      dedupResult.available !== false &&
      dedupResult.dedup_result_id &&
      dedupResult.backup_id !== undefined &&
      String(dedupResult.backup_id) === String(backupId)
  );
}

async function getChunkIndex(options = {}) {
  if (config.teamB.mode === "mock") {
    return {
      total_chunks: 128,
      indexed_chunks: 128,
      coverage_ratio: 1.0,
      healthy_chunks: 128,
      corrupted_chunks: 0,
    };
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  return request(`${config.teamB.baseUrl}/api/v1/chunks/index`, { headers });
}

async function getDedupMetrics(options = {}) {
  if (config.teamB.mode === "mock") {
    return {
      total_deduped_gb: 42.5,
      global_savings_ratio: 0.31,
      avg_compute_ms: 120,
    };
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  return request(`${config.teamB.baseUrl}/api/v1/metrics/dedup`, { headers });
}

async function computeDedup(payload, options = {}) {
  if (config.teamB.mode === "mock") {
    return {
      result_id: "ded_mock_" + Date.now(),
      unique_chunks: payload?.hashes?.length || 10,
      duplicate_chunks: 2,
      savings_ratio: 0.25,
    };
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  return request(`${config.teamB.baseUrl}/api/v1/dedup/compute`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload || {}),
  });
}

async function verifyIntegrity(payload, options = {}) {
  if (config.teamB.mode === "mock") {
    const expectedRoot = payload?.expected_merkle_root || "m_root_mock_123";
    return {
      verified: true,
      status: "VERIFIED",
      expected_merkle_root: expectedRoot,
      actual_merkle_root: expectedRoot,
      total_chunks: payload?.chunk_hashes?.length || 12,
      verified_chunk_count: payload?.chunk_hashes?.length || 12,
      corrupted_chunk_count: 0,
      verified_chunks: payload?.chunk_hashes?.length || 12,
      corrupted_chunks: 0,
      timestamp: new Date().toISOString(),
    };
  }

  const headers = {};
  if (options.correlationId) headers["X-Correlation-ID"] = options.correlationId;

  return request(`${config.teamB.baseUrl}/api/v1/integrity/verify`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload || {}),
  });
}

module.exports = {
  getDedupResult,
  getStoredVerification,
  getVerification,
  hasStoredManifest,
  getChunkIndex,
  getDedupMetrics,
  computeDedup,
  verifyIntegrity,
};
