
// src/utils/identityAdapter.js

const config = require("../config/env");

function parseIdentityMap() {
  const map = new Map();
  const rawMap =
    config.teamC?.identityMap || process.env.TEAM_C_IDENTITY_MAP;

  if (!rawMap) return map;

  let parsed = rawMap;

  if (typeof rawMap === "string") {
    const trimmed = rawMap.trim();

    if (!trimmed) return map;

    if (trimmed.startsWith("{")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        console.error(
          "Invalid TEAM_C_IDENTITY_MAP JSON:",
          err.message
        );
        return map;
      }
    } else {
      parsed = {};

      for (const pair of trimmed.split(",")) {
        const [dId, cId] = pair.split(/[:=]/).map((s) => s.trim());

        if (dId && cId) parsed[dId] = cId;
      }
    }
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    for (const [dId, cId] of Object.entries(parsed)) {
      const id = Number(cId);

      if (Number.isInteger(id) && id > 0) {
        map.set(String(dId), id);
      }
    }
  }

  return map;
}

function getRequiredTeamCUserId(user) {
  if (!user) {
    const err = new Error("Authenticated user identity is missing.");
    err.status = 401;
    err.code = "UNAUTHORIZED";
    throw err;
  }

  // Prefer the ID returned by Team C during successful login.
  const verifiedId = Number(user.teamC_user_id);

  if (
    user.teamC_user_id !== undefined &&
    user.teamC_user_id !== null &&
    Number.isInteger(verifiedId) &&
    verifiedId > 0
  ) {
    return verifiedId;
  }

  // Otherwise, use an explicitly configured Team D -> Team C mapping.
  if (user.user_id === undefined || user.user_id === null) {
    const err = new Error("Authenticated user identity is missing.");
    err.status = 401;
    err.code = "UNAUTHORIZED";
    throw err;
  }

  const mappedId = parseIdentityMap().get(String(user.user_id));

  if (mappedId) return mappedId;

  // Only permit numeric fallback in mock mode.
  if (config.teamC?.mode === "mock") {
    const id = Number(user.user_id);

    if (Number.isInteger(id) && id > 0) return id;
  }

  const err = new Error(
    `No verified Team C numeric user_id is available for user '${user.user_id}'.`
  );
  err.status = 400;
  err.code = "IDENTITY_MAPPING_ERROR";
  throw err;
}

function matchesUser(fileOrRecordUserId, authenticatedUser) {
  if (
    fileOrRecordUserId === undefined ||
    fileOrRecordUserId === null ||
    !authenticatedUser
  ) {
    return false;
  }

  const targetId = String(fileOrRecordUserId);

  // Match the Team D identity.
  if (
    authenticatedUser.user_id !== undefined &&
    targetId === String(authenticatedUser.user_id)
  ) {
    return true;
  }

  // Match the verified Team C identity.
  try {
    return targetId === String(getRequiredTeamCUserId(authenticatedUser));
  } catch {
    return false;
  }
}

module.exports = {
  parseIdentityMap,
  getRequiredTeamCUserId,
  matchesUser,
};
