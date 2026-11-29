
const jwt = require("jsonwebtoken");
const users = require("../mocks/users");
const teamCClient = require("../clients/teamCClient");
const config = require("../config/env");
const { fail } = require("../utils/response");

async function authMiddleware(req, res, next) {
  const isStreamRequest =
    req.method === "GET" &&
    req.path === "/stream" &&
    req.baseUrl === "/api/v1/ui";

  const authHeader = isStreamRequest
    ? `Bearer ${req.query.token || ""}`
    : req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return fail(
      res,
      401,
      "UNAUTHORIZED",
      "Missing or invalid Authorization header."
    );
  }

  let decoded;

  try {
    decoded = jwt.verify(
      authHeader.slice(7).trim(),
      config.jwtSecret
    );
  } catch {
    return fail(
      res,
      401,
      "UNAUTHORIZED",
      "Invalid or expired session token."
    );
  }

  const teamCUserId = decoded.teamC_user_id;
  const teamCRole = decoded.teamC_role ?? decoded.role;

  if (
    decoded.user_id === undefined ||
    decoded.user_id === null ||
    !decoded.role
  ) {
    return fail(
      res,
      401,
      "UNAUTHORIZED",
      "Session token does not contain a valid user identity."
    );
  }

  let verifiedUser;

  if (config.teamC.mode === "mock") {
    verifiedUser = users.find(
      (u) => String(u.user_id) === String(decoded.user_id)
    );
  } else {
    if (
      teamCUserId === undefined ||
      teamCUserId === null ||
      !Number.isInteger(Number(teamCUserId)) ||
      Number(teamCUserId) <= 0
    ) {
      return fail(
        res,
        401,
        "UNAUTHORIZED",
        "Session token does not contain a valid Team C user ID."
      );
    }

    try {
      const result = await teamCClient.getUser(teamCUserId, {
        correlationId: req.correlationId,
      });

      verifiedUser = result?.data ?? result;
    } catch (err) {
      console.error("[Auth middleware] Team C user lookup failed:", {
        status: err.status,
        code: err.code,
        upstreamStatus: err.upstreamStatus,
      });

      if (err.status === 404) {
        return fail(
          res,
          401,
          "UNAUTHORIZED",
          "The session user no longer exists."
        );
      }

      return fail(
        res,
        502,
        "TEAM_C_UNAVAILABLE",
        "Unable to verify the session with Team C."
      );
    }
  }

  if (!verifiedUser) {
    return fail(
      res,
      401,
      "UNAUTHORIZED",
      "Session user was not found."
    );
  }

  const status =
    verifiedUser.status ||
    (verifiedUser.is_active === false ? "DISABLED" : "ACTIVE");

  if (status === "DISABLED" || verifiedUser.is_active === false) {
    return fail(
      res,
      403,
      "USER_DISABLED",
      "User account is disabled."
    );
  }

  // Keep the authenticated identity and Team C identity separate.
  // Team C's ID must not overwrite the application's user_id.
  req.user = {
    ...verifiedUser,
    user_id: decoded.user_id,
    role: verifiedUser.role ?? decoded.role,
    name:
      verifiedUser.name ??
      decoded.name ??
      verifiedUser.username ??
      decoded.username,
    teamC_user_id: teamCUserId ?? verifiedUser.user_id,
    teamC_role: teamCRole,
    status: status || "ACTIVE",
  };

  next();
}

module.exports = authMiddleware;
