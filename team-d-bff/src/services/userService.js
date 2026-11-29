// src/services/userService.js

const teamCClient = require("../clients/teamCClient");
const config = require("../config/env");
const identityAdapter = require("../utils/identityAdapter");

const VALID_ROLES = ["Employee", "IT Admin", "Auditor"];

function isRealTeamC() {
  return config.teamC.mode === "real" || config.teamC.mode === "live";
}

function getAdminOptions(actorUser, correlationId) {
  if (!actorUser || actorUser.user_id == null || !actorUser.role) {
    const err = new Error(
      "The logged-in administrator's identity is missing."
    );
    err.status = 401;
    err.code = "IDENTITY_REQUIRED";
    throw err;
  }

  if (
    actorUser.role !== "IT Admin" ||
    (actorUser.teamC_role ?? actorUser.role) !== "IT Admin"
  ) {
    const err = new Error("Only an IT Admin may manage users.");
    err.status = 403;
    err.code = "FORBIDDEN";
    throw err;
  }

  if (isRealTeamC()) {
    identityAdapter.getRequiredTeamCUserId(actorUser);
  }

  return { user: actorUser, correlationId };
}

function normalizeUser(user) {
  if (!user || user.user_id == null) {
    const err = new Error("Team C returned an invalid user response.");
    err.status = 502;
    err.code = "UPSTREAM_INVALID_RESPONSE";
    throw err;
  }

  let status = user.status;
  if (user.is_active !== undefined && user.is_active !== null) {
    const isActive =
      user.is_active === true ||
      user.is_active === 1 ||
      user.is_active === "1";
    const isDisabled =
      user.is_active === false ||
      user.is_active === 0 ||
      user.is_active === "0";

    if (!isActive && !isDisabled) {
      const err = new Error("Team C returned an invalid user active status.");
      err.status = 502;
      err.code = "UPSTREAM_INVALID_RESPONSE";
      throw err;
    }

    status = isActive ? "ACTIVE" : "DISABLED";
  }

  if (status !== "ACTIVE" && status !== "DISABLED") {
    const err = new Error("Team C returned an invalid user status.");
    err.status = 502;
    err.code = "UPSTREAM_INVALID_RESPONSE";
    throw err;
  }

  const {
    password: ignoredPassword,
    password_hash: ignoredPasswordHash,
    ...safeUser
  } = user;

  return {
    ...safeUser,
    role: user.role ?? user.role_name,
    status,
  };
}

async function listUsers(actorUser, correlationId) {
  const users = await teamCClient.getUsers(
    getAdminOptions(actorUser, correlationId)
  );

  if (!Array.isArray(users)) {
    const err = new Error("Team C returned an invalid user list.");
    err.status = 502;
    err.code = "UPSTREAM_INVALID_RESPONSE";
    throw err;
  }

  return users.map(normalizeUser);
}

async function getUserById(userId, correlationId) {
  const user = await teamCClient.getUser(userId, { correlationId });
  if (!user) {
    const err = new Error(`User with ID '${userId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }
  return user;
}

async function createUser(userData, actorUser, correlationId) {
  const { name, username, role, password, email } = userData || {};

  if (
    typeof name !== "string" ||
    !name.trim() ||
    typeof username !== "string" ||
    !username.trim() ||
    typeof role !== "string" ||
    typeof password !== "string" ||
    !password
  ) {
    const err = new Error(
      "name, username, role, and password are required."
    );
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (
    username.length < 3 ||
    username.length > 50 ||
    !/^[A-Za-z0-9_.-]+$/.test(username)
  ) {
    const err = new Error(
      "Username must be 3-50 characters and contain only letters, numbers, _, . or -."
    );
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (password.length < 8 || password.length > 200) {
    const err = new Error(
      "Password must be between 8 and 200 characters."
    );
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (!VALID_ROLES.includes(role)) {
    const err = new Error(
      `Invalid role. Allowed roles: ${VALID_ROLES.join(", ")}`
    );
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (email !== undefined && (
    typeof email !== "string" ||
    email.length > 150 ||
    !email.includes("@")
  )) {
    const err = new Error("Email must be valid and no longer than 150 characters.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const options = getAdminOptions(actorUser, correlationId);

  const payload = {
    name: name.trim(),
    username: username.trim(),
    role,
    password,
  };

  if (email !== undefined && email.trim()) {
    payload.email = email.trim();
  }

  // Team C checks duplicate usernames/emails and is the
  // authoritative source for user records.
  const createdUser = await teamCClient.createUser(payload, options);

  // Do not return a password or password hash to the frontend.
  if (!createdUser || createdUser.user_id == null) {
    const err = new Error(
      "Team C returned an invalid user-creation response."
    );
    err.status = 502;
    err.code = "UPSTREAM_INVALID_RESPONSE";
    throw err;
  }

  return normalizeUser(createdUser);
}


async function updateUser(userId, updateData, actorUser, correlationId) {
  const options = getAdminOptions(actorUser, correlationId);

  if (isRealTeamC()) {
    const err = new Error(
      "Team C does not support editing user profiles or roles."
    );
    err.status = 501;
    err.code = "UNSUPPORTED_OPERATION";
    throw err;
  }

  const existing = await teamCClient.getUser(userId, { correlationId });
  if (!existing) {
    const err = new Error(`User with ID '${userId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  if (updateData.role && !VALID_ROLES.includes(updateData.role)) {
    const err = new Error(`Invalid role '${updateData.role}'. Allowed roles: ${VALID_ROLES.join(", ")}`);
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  return teamCClient.updateUser(userId, updateData, options);
}

async function updateUserStatus(userId, status, actorUser, correlationId) {
  const options = getAdminOptions(actorUser, correlationId);
  const normalizedStatus = typeof status === "string" ? status.toUpperCase() : null;
  if (!["ACTIVE", "DISABLED"].includes(normalizedStatus)) {
    const err = new Error("Status must be 'ACTIVE' or 'DISABLED'.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const updatedUser = await teamCClient.updateUserStatus(
    userId,
    normalizedStatus,
    options
  );
  if (!updatedUser) {
    const err = new Error(`User with ID '${userId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  return normalizeUser(updatedUser);
}

async function resetPassword(userId, newPassword, actorUser, correlationId) {
  if (!newPassword || typeof newPassword !== "string") {
    const err = new Error("New password is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const options = getAdminOptions(actorUser, correlationId);

  if (isRealTeamC()) {
    const err = new Error("Team C does not support administrator password reset.");
    err.status = 501;
    err.code = "UNSUPPORTED_OPERATION";
    throw err;
  }

  const existing = await teamCClient.getUser(userId, { correlationId });
  if (!existing) {
    const err = new Error(`User with ID '${userId}' not found.`);
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }

  return teamCClient.resetPassword(userId, newPassword, options);
}

module.exports = {
  listUsers,
  getUserById,
  createUser,
  updateUser,
  updateUserStatus,
  resetPassword,
};
