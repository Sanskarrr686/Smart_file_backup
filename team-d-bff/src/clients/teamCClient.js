// src/clients/teamCClient.js

const config = require("../config/env");
const { request } = require("./httpClient");
const crypto = require("crypto");

const {
  files,
  fileVersions,
  backups,
  restores,
  storageReport,
  auditLog,
  db,
} = require("../mocks/teamC");

const usersMock = require("../mocks/users");
const identityAdapter = require("../utils/identityAdapter");

function makeHeaders(arg1, arg2) {
  let user = null;
  let userId = null;
  let role = null;
  let options = {};

  // A real authenticated user object must contain user_id.
  if (
    arg1 &&
    typeof arg1 === "object" &&
    arg1.user_id !== undefined &&
    arg1.user_id !== null
  ) {
    user = arg1;
    options = arg2 && typeof arg2 === "object" ? arg2 : {};
  } else if (
    typeof arg1 === "string" ||
    typeof arg1 === "number"
  ) {
    userId = arg1;

    if (typeof arg2 === "string") {
      role = arg2;
    } else if (arg2 && typeof arg2 === "object") {
      options = arg2;
    }
  } else if (arg1 && typeof arg1 === "object") {
    // Options objects such as { userId, role, correlationId }
    options = arg1;
    userId = arg1.userId ?? null;
    role = arg1.role ?? null;
    user = arg1.user ?? null;
  }

  if (arg2 && typeof arg2 === "object") {
    if (arg2.user) user = arg2.user;
    if (arg2.userId !== undefined) userId = arg2.userId;
    if (arg2.role) role = arg2.role;
  }

  if (options.user) user = options.user;
  if (options.userId !== undefined) userId = options.userId;
  if (options.role) role = options.role;

  const headers = {};

  if (options.correlationId) {
    headers["X-Correlation-ID"] = options.correlationId;
  }

  if (
    config.teamC.mode !== "real" &&
    config.teamC.mode !== "live"
  ) {
    return headers;
  }

  const secret = config.teamC.serviceSecret;

  if (!secret) {
    const err = new Error(
      "Team C service secret is not configured."
    );
    err.status = 500;
    err.code = "CONFIG_ERROR";
    throw err;
  }

  headers.Authorization = `Bearer ${secret}`;

  if (user) {
    const numericUserId =
      identityAdapter.getRequiredTeamCUserId(user);
    const teamCRole =
      user.teamC_role ?? user.role ?? role ?? options.role;

    if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
      const err = new Error(
        "A valid numeric Team C user ID is required."
      );
      err.status = 400;
      err.code = "INVALID_USER_ID";
      throw err;
    }

    if (!["Employee", "IT Admin", "Auditor"].includes(teamCRole)) {
      const err = new Error(
        "A valid Team C role is required."
      );
      err.status = 400;
      err.code = "INVALID_ROLE";
      throw err;
    }

    headers["X-TeamC-User-Id"] = String(numericUserId);
    headers["X-TeamC-Role"] = teamCRole;
  } else if (userId !== null && userId !== undefined) {
    // The calling service has already resolved this ID.
    const numericUserId = Number(userId);

    if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
      const err = new Error(
        "A valid numeric Team C user ID is required."
      );
      err.status = 400;
      err.code = "INVALID_USER_ID";
      throw err;
    }

    headers["X-TeamC-User-Id"] = String(numericUserId);
    headers["X-TeamC-Role"] = role || "Employee";
  }

  return headers;
}

function requireUserManagementIdentity(options = {}) {
  if (config.teamC.mode !== "real" && config.teamC.mode !== "live") {
    return;
  }

  const user = options.user;
  if (!user) {
    const err = new Error("Authenticated Team C user identity is required.");
    err.status = 401;
    err.code = "IDENTITY_REQUIRED";
    throw err;
  }

  identityAdapter.getRequiredTeamCUserId(user);

  const role = user.teamC_role ?? user.role;
  if (!["Employee", "IT Admin", "Auditor"].includes(role)) {
    const err = new Error("A valid Team C role is required.");
    err.status = 400;
    err.code = "INVALID_ROLE";
    throw err;
  }
}


function unwrapResponse(res) {
  if (res && typeof res === "object" && res.data !== undefined) {
    return res.data;
  }
  return res;
}

function extractItems(response, propertyNames) {
  const payload = unwrapResponse(response);
  if (Array.isArray(payload)) return payload;

  for (const propertyName of propertyNames) {
    if (Array.isArray(payload?.[propertyName])) {
      return payload[propertyName];
    }
  }

  for (const propertyName of propertyNames) {
    if (Array.isArray(payload?.data?.[propertyName])) {
      return payload.data[propertyName];
    }
  }

  const err = new Error("Team C returned an invalid list response.");
  err.status = 502;
  err.code = "UPSTREAM_INVALID_RESPONSE";
  throw err;
}

function resolveListArguments(userOrUserId, roleOrOptions, options = {}) {
  if (userOrUserId && typeof userOrUserId === "object") {
    return {
      user: userOrUserId,
      userId: userOrUserId.user_id,
      role: userOrUserId.role,
      options: roleOrOptions || {},
    };
  }

  if (roleOrOptions && typeof roleOrOptions === "object") {
    return {
      user: roleOrOptions.user || options.user || null,
      userId: userOrUserId,
      role: roleOrOptions.role || options.role || null,
      options: roleOrOptions,
    };
  }

  return {
    user: options.user || null,
    userId: userOrUserId,
    role: roleOrOptions || options.role || null,
    options,
  };
}

function buildListQuery(options, supportedFilters, user, userId) {
  const params = new URLSearchParams();

  for (const key of ["limit", "offset", ...supportedFilters]) {
    if (options[key] !== undefined && options[key] !== null && options[key] !== "") {
      params.set(key, String(options[key]));
    }
  }

  if (user?.role === "Employee") {
    const scopedUserId =
      config.teamC.mode === "mock"
        ? user.user_id
        : identityAdapter.getRequiredTeamCUserId(user);
    params.set("user_id", String(scopedUserId));
  } else if (
    options.user_id !== undefined &&
    options.user_id !== null &&
    options.user_id !== ""
  ) {
    params.set("user_id", String(options.user_id));
  } else if (
    !user &&
    userId !== undefined &&
    userId !== null &&
    userId !== ""
  ) {
    params.set("user_id", String(userId));
  }

  return params.toString();
}

function filterAndPaginateMock(items, options, filters) {
  let filtered = items;

  for (const key of filters) {
    if (options[key] !== undefined && options[key] !== null && options[key] !== "") {
      filtered = filtered.filter(
        (item) => String(item[key]) === String(options[key])
      );
    }
  }

  const total = filtered.length;
  const offset = Math.max(0, Number.parseInt(options.offset, 10) || 0);
  const limit = Number.parseInt(options.limit, 10);
  if (Number.isSafeInteger(limit) && limit >= 0) {
    filtered = filtered.slice(offset, offset + limit);
  } else if (offset) {
    filtered = filtered.slice(offset);
  }

  return { items: filtered, total, offset, ...(Number.isSafeInteger(limit) && limit >= 0 ? { limit } : {}) };
}

async function getFiles(userOrUserId, roleOrOptions, options = {}) {
  let userId = userOrUserId;
  let role = roleOrOptions;
  let opts = options;

  if (userOrUserId && typeof userOrUserId === "object") {
    userId = userOrUserId.user_id;
    role = userOrUserId.role;
    opts = roleOrOptions || {};
  }

  if (config.teamC.mode === "mock") {
    if (role === "IT Admin" || role === "Auditor") {
      return files;
    }
    return files.filter((f) => String(f.owner_id) === String(userId));
  }

  const res = await request(
    `${config.teamC.baseUrl}/api/v1/files`,
    { headers: makeHeaders(userOrUserId && typeof userOrUserId === "object" ? userOrUserId : { userId, role }, opts) }
  );
  return unwrapResponse(res);
}

async function getFile(fileId, options = {}) {
  if (config.teamC.mode === "mock") {
    return files.find((f) => String(f.file_id) === String(fileId)) || null;
  }

  const identity = options.user ?? options.userId;
  const listing = await getFiles(
    identity,
    options.user ? options : options.role,
    options
  );
  const items = extractItems(listing, ["items", "files"]);
  return items.find(
    (file) =>
      file &&
      typeof file === "object" &&
      String(file.file_id) === String(fileId)
  ) || null;
}

async function updateFile(fileId, updateData, options = {}) {
  if (config.teamC.mode === "mock") {
    const file = files.find((f) => f.file_id === fileId);
    if (!file) return null;
    Object.assign(file, updateData);
    file.modified = new Date().toISOString();
    db.save();
    return file;
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/files/${encodeURIComponent(fileId)}`,
    {
      method: "PATCH",
      headers: {
        ...makeHeaders(options),
        "Content-Type": "application/json",
      },
    }
  );
}

async function deleteFile(fileId, options = {}) {
  if (config.teamC.mode === "mock") {
    const idx = files.findIndex((f) => f.file_id === fileId);
    if (idx === -1) return { success: false, reason: "NOT_FOUND" };
    files.splice(idx, 1);
    db.save();
    return { success: true };
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/files/${encodeURIComponent(fileId)}`,
    {
      method: "DELETE",
      headers: makeHeaders(options),
    }
  );
}


async function getFileVersions(fileId, options = {}) {
  if (config.teamC.mode === "mock") {
    return fileVersions[fileId] || [];
  }

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/files/${encodeURIComponent(
      fileId
    )}/versions`,
    { headers: makeHeaders(options) }
  );

  return unwrapResponse(response);
}


async function getFileRetention(fileId, options = {}) {
  if (config.teamC.mode === "mock") {
    return { file_id: fileId, retention_days: 90, policy: "STANDARD" };
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/files/${encodeURIComponent(
      fileId
    )}/retention`,
    { headers: makeHeaders(options) }
  );
}

async function getVersionChunks(versionId, options = {}) {
  if (config.teamC.mode === "mock") {
    return [
      { chunk_id: "chk_1", checksum: "hash1", size: 4096 },
      { chunk_id: "chk_2", checksum: "hash2", size: 4096 },
    ];
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/versions/${encodeURIComponent(
      versionId
    )}/chunks`,
    { headers: makeHeaders(options) }
  );
}

async function getBackups(userOrUserId, roleOrOptions, options = {}) {
  const { user, userId, role, options: opts } = resolveListArguments(
    userOrUserId,
    roleOrOptions,
    options
  );

  if (config.teamC.mode === "mock") {
    const scoped = role === "IT Admin" || role === "Auditor"
      ? backups
      : backups.filter((backup) => String(backup.user_id) === String(userId));
    return filterAndPaginateMock(
      scoped,
      opts,
      ["user_id", "file_id", "state"]
    );
  }

  const query = buildListQuery(
    opts,
    ["user_id", "file_id", "state"],
    user,
    userId
  );
  const response = await request(
    `${config.teamC.baseUrl}/api/v1/backups${query ? `?${query}` : ""}`,
    { headers: makeHeaders(user || { userId, role }, opts) }
  );
  const payload = unwrapResponse(response);
  const items = extractItems(payload, ["items", "backups"]);
  return { ...(payload && !Array.isArray(payload) ? payload : {}), items };
}



async function getBackup(backupId, options = {}) {
  if (config.teamC.mode === "mock") {
    return backups.find(
      (b) => String(b.backup_id) === String(backupId)
    ) || null;
  }

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/backups/${encodeURIComponent(
      backupId
    )}`,
    { headers: makeHeaders(options) }
  );

  return unwrapResponse(response);
}



async function createBackup(
  { user_id, file_id, version_id, backup_type = "FULL" },
  options = {}
) {
  if (!user_id || !file_id || !version_id) {
    const err = new Error("user_id, file_id and version_id are required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (config.teamC.mode === "mock") {
    const backup_id = "bkp_" + crypto.randomBytes(3).toString("hex");

    const newBackup = {
      backup_id,
      file_id,
      version_id,
      backup_type,
      state: "QUEUED",
      date: new Date().toISOString(),
      user_id,
    };

    backups.push(newBackup);
    db.save();
    return newBackup;
  }

  const headers = {
    ...makeHeaders(options),
    "Content-Type": "application/json",
  };

  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  if (!options.idempotencyKey) {
    const err = new Error("Idempotency-Key header is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/backups`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id,
        file_id,
        version_id,
        backup_type,
      }),
    }
  );

  const backup = unwrapResponse(response);
  if (
    !backup ||
    typeof backup !== "object" ||
    backup.backup_id === undefined ||
    backup.backup_id === null
  ) {
    const err = new Error("Team C returned a malformed backup response.");
    err.status = 502;
    err.code = "UPSTREAM_INVALID_RESPONSE";
    throw err;
  }

  return backup;
}


async function cancelBackup(backupId, options = {}) {
  if (config.teamC.mode === "mock") {
    const backup = backups.find((b) => b.backup_id === backupId);
    if (backup) backup.state = "CANCELLED";
    return backup || { backup_id: backupId, state: "CANCELLED" };
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/backups/${encodeURIComponent(
      backupId
    )}/cancel`,
    {
      method: "POST",
      headers: makeHeaders(options),
    }
  );
}




async function getRestore(restoreId, options = {}) {
  if (config.teamC.mode === "mock") {
    return restores.find(
      (r) => String(r.restore_id) === String(restoreId)
    ) || null;
  }

  const response = await request(
    `${config.teamC.baseUrl}/restore/${encodeURIComponent(
      restoreId
    )}`,
    { headers: makeHeaders(options) }
  );

  return unwrapResponse(response);
}




async function createRestore(
  { backup_id, file_id, version_id },
  options = {}
) {
  if (!backup_id || !version_id) {
    const err = new Error(
      "backup_id and version_id are required."
    );
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (config.teamC.mode === "mock") {
    const restore_id = "rst_" + crypto.randomBytes(3).toString("hex");

    const newRestore = {
      restore_id,
      backup_id,
      file_id,
      version_id,
      state: "PENDING",
      requested_at: new Date().toISOString(),
      user_id: options.userId ?? null,
    };

    restores.push(newRestore);
    db.save();
    return newRestore;
  }

  const headers = {
    ...makeHeaders(options),
    "Content-Type": "application/json",
  };

  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  const response = await request(
    `${config.teamC.baseUrl}/restore`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        backup_id,
        version_id,
      }),
    }
  );

  return unwrapResponse(response);
}


async function commitRestore(restoreId, options = {}) {
  if (!restoreId) {
    const err = new Error("Restore ID is required.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  if (config.teamC.mode === "mock") {
    const restore = restores.find(
      (r) => String(r.restore_id) === String(restoreId)
    );

    if (!restore) {
      const err = new Error(`Restore '${restoreId}' not found.`);
      err.status = 404;
      err.code = "NOT_FOUND";
      throw err;
    }

    // Mock only: keep the mock restore workflow usable.
    restore.state = "COMPLETED";
    restore.commit_status = "COMPLETED";
    db.save();
    return restore;
  }

  const response = await request(
    `${config.teamC.baseUrl}/internal/v1/restores/commit`,
    {
      timeout: 180000,
      method: "POST",
      headers: {
        ...makeHeaders(options),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ restore_id: restoreId }),
    }
  );

  return unwrapResponse(response);
}


// Streams the verified restored bytes from Team C (raw bytes, not JSON).
async function downloadRestore(restoreId, options = {}) {
  if (config.teamC.mode === "mock") {
    const err = new Error("Restore download is only available in real Team C mode.");
    err.status = 501;
    err.code = "ENDPOINT_NOT_SUPPORTED";
    throw err;
  }

  const response = await fetch(
    `${config.teamC.baseUrl}/api/v1/restores/${encodeURIComponent(restoreId)}/download`,
    { headers: makeHeaders(options), signal: AbortSignal.timeout(60000) }
  );

  if (!response.ok) {
    let code = "UPSTREAM_FAILURE";
    let message = `Team C restore download failed (HTTP ${response.status}).`;
    try {
      const payload = await response.json();
      code = payload?.error?.code || code;
      message = payload?.error?.message || message;
    } catch { /* body was not JSON */ }
    const err = new Error(message);
    err.status = response.status;
    err.code = code;
    throw err;
  }

  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") || "application/octet-stream",
    contentDisposition: response.headers.get("content-disposition") || null,
  };
}

async function getStorageReport(options = {}) {
  if (config.teamC.mode === "mock") {
    return storageReport;
  }

  return request(`${config.teamC.baseUrl}/api/v1/reports/storage`, {
    headers: makeHeaders(options),
  });
}

async function getAuditLog(options = {}) {
  if (config.teamC.mode === "mock") {
    return auditLog;
  }

  return request(`${config.teamC.baseUrl}/api/v1/audit`, {
    headers: makeHeaders(options),
  });
}

// User Management methods
async function getUsers(options = {}) {
  if (config.teamC.mode === "mock") {
    return usersMock.map(({ password, ...u }) => u);
  }

  requireUserManagementIdentity(options);

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/users`,
    { headers: makeHeaders(options) }
  );

  return unwrapResponse(response);
}



async function getUser(userId, options = {}) {
  if (config.teamC.mode === "mock") {
    const user = usersMock.find(
      (u) => String(u.user_id) === String(userId)
    );

    if (!user) return null;

    const { password, ...safeUser } = user;
    return safeUser;
  }

  if (
    userId === undefined ||
    userId === null ||
    String(userId).trim() === ""
  ) {
    const err = new Error("Team C user ID is required.");
    err.status = 400;
    err.code = "INVALID_USER_ID";
    throw err;
  }

  const headers = makeHeaders({
    correlationId: options.correlationId,
  });

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/integration/users/${encodeURIComponent(userId)}`,
    { headers }
  );

  return unwrapResponse(response);
}



async function verifyCredentials(username, password, options = {}) {
  if (config.teamC.mode === "mock") {
    return usersMock.find((u) => u.username === username) || null;
  }

  const headers = {
    ...makeHeaders({
      correlationId: options.correlationId,
    }),
    "Content-Type": "application/json",
  };

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/auth/verify-credentials`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ username, password }),
    }
  );

  return unwrapResponse(response);
}



async function createUser(userData, options = {}) {
  if (config.teamC.mode === "mock") {
    const duplicate = usersMock.find(
      (user) =>
        user.username.toLowerCase() === userData.username.toLowerCase() ||
        (userData.email &&
          user.email &&
          user.email.toLowerCase() === userData.email.toLowerCase())
    );

    if (duplicate) {
      const err = new Error("Username or email already exists.");
      err.status = 409;
      err.code = duplicate.username.toLowerCase() === userData.username.toLowerCase()
        ? "DUPLICATE_USERNAME"
        : "DUPLICATE_EMAIL";
      throw err;
    }

    const bcrypt = require("bcryptjs");
    const user_id = "u_" + Math.floor(100 + Math.random() * 900);

    const newUser = {
      user_id,
      name: userData.name || userData.username,
      username: userData.username,
      password: bcrypt.hashSync(userData.password, 10),
      role: userData.role,
      status: "ACTIVE",
      created_at: new Date().toISOString(),
    };

    usersMock.push(newUser);

    const { password, ...safeUser } = newUser;
    return safeUser;
  }

  requireUserManagementIdentity(options);

  const headers = {
    ...makeHeaders(options),
    "Content-Type": "application/json",
  };

  // Log diagnostic details without exposing passwords or secrets.
  console.log("[Team C] Creating user:", {
    username: userData.username,
    role: userData.role,
    adminUserId: headers["X-TeamC-User-Id"] || "(missing)",
    adminRole: headers["X-TeamC-Role"] || "(missing)",
    serviceSecretPresent: Boolean(headers.Authorization),
  });

  const response = await request(
    `${config.teamC.baseUrl}/api/v1/users`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(userData),
    }
  );

  return unwrapResponse(response);
}


async function updateUser(userId, updateData, options = {}) {
  if (config.teamC.mode === "mock") {
    const user = usersMock.find((u) => u.user_id === userId);
    if (!user) return null;
    if (updateData.name) user.name = updateData.name;
    if (updateData.role) user.role = updateData.role;
    if (typeof updateData.is_active === "boolean") {
      user.status = updateData.is_active ? "ACTIVE" : "DISABLED";
    }
    const { password, ...safeUser } = user;
    return safeUser;
  }

  requireUserManagementIdentity(options);
  if (
    !updateData ||
    typeof updateData !== "object" ||
    typeof updateData.is_active !== "boolean" ||
    Object.keys(updateData).some((key) => key !== "is_active")
  ) {
    const err = new Error(
      "Team C only supports changing a user's active status."
    );
    err.status = 501;
    err.code = "UNSUPPORTED_OPERATION";
    throw err;
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/users/${encodeURIComponent(userId)}`,
    {
      method: "PATCH",
      headers: {
        ...makeHeaders(options),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ is_active: updateData.is_active }),
    }
  );
}


async function updateUserStatus(userId, status, options = {}) {
  if (config.teamC.mode === "mock") {
    const user = usersMock.find(
      (u) => String(u.user_id) === String(userId)
    );

    if (!user) return null;

    user.status =
      typeof status === "boolean"
        ? status
          ? "ACTIVE"
          : "DISABLED"
        : status;

    const { password, ...safeUser } = user;
    return safeUser;
  }

  const isActive =
    typeof status === "boolean"
      ? status
      : String(status).toUpperCase() === "ACTIVE"
        ? true
        : String(status).toUpperCase() === "DISABLED"
          ? false
          : null;

  if (isActive === null) {
    const err = new Error("Status must be 'ACTIVE' or 'DISABLED'.");
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  const response = await updateUser(userId, { is_active: isActive }, options);
  return unwrapResponse(response);
}


async function resetPassword(userId, newPassword, options = {}) {
  if (config.teamC.mode === "mock") {
    const user = usersMock.find((u) => u.user_id === userId);
    if (!user) return null;
    const bcrypt = require("bcryptjs");
    user.password = bcrypt.hashSync(newPassword, 10);
    const { password, ...safeUser } = user;
    return safeUser;
  }

  const err = new Error("Team C does not support administrator password reset.");
  err.status = 501;
  err.code = "UNSUPPORTED_OPERATION";
  throw err;
}

async function changePassword(userId, currentPassword, newPassword, options = {}) {
  if (config.teamC.mode === "mock") {
    const user = usersMock.find((u) => u.user_id === userId);
    if (!user) return { success: false, reason: "USER_NOT_FOUND" };
    const bcrypt = require("bcryptjs");
    const isValid =
      user.password && (user.password.startsWith("$2a$") || user.password.startsWith("$2b$"))
        ? bcrypt.compareSync(currentPassword, user.password)
        : user.password === currentPassword;
    if (!isValid) {
      return { success: false, reason: "INVALID_CURRENT_PASSWORD" };
    }
    user.password = bcrypt.hashSync(newPassword, 10);
    return { success: true };
  }

  return request(
    `${config.teamC.baseUrl}/api/v1/users/${encodeURIComponent(
      userId
    )}/change-password`,
    {
      method: "POST",
      headers: makeHeaders(options),
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword,
      }),
    }
  );
}

async function registerFile(fileData, options = {}) {
  if (config.teamC.mode === "mock") {
    const {
      file_id,
      name,
      type = "file",
      size_kb,
      size_bytes,
      owner_id,
      storage_provider,
      storage_bucket,
      storage_key,
      checksum,
      content_type,
    } = fileData;

    const newFile = {
      file_id: file_id || "f_" + crypto.randomBytes(3).toString("hex"),
      name,
      type,
      size_kb: size_kb || (size_bytes ? Math.round(size_bytes / 1024) : 0),
      size_bytes: size_bytes || (size_kb ? size_kb * 1024 : 0),
      modified: new Date().toISOString(),
      versions: 1,
      owner_id,
      storage_provider,
      storage_bucket,
      storage_key,
      storage_ref: {
        provider: storage_provider,
        bucket: storage_bucket,
        key: storage_key,
      },
      checksum,
      content_type,
      storage_status: "AVAILABLE",
    };

    files.push(newFile);

    if (!fileVersions[newFile.file_id]) {
      fileVersions[newFile.file_id] = [
        {
          version_id: "v1",
          state: "CURRENT",
          size_kb: newFile.size_kb,
          checksum: checksum || "sha256_mock_hash",
          created_at: newFile.modified,
          storage_key: storage_key,
        },
      ];
    }

    db.save();
    return newFile;
  }

  return request(`${config.teamC.baseUrl}/api/v1/files`, {
    method: "POST",
    headers: makeHeaders(options),
    body: JSON.stringify(fileData),
  });
}
async function uploadFileMultipart(fileParams, options = {}) {
  const {
    fileBuffer,
    fileName,
    userId,
    user,
    role,
    locationId,
    policyId,
    contentType,
  } = fileParams;

  if (config.teamC.mode === "mock") {
    return registerFile({
      name: fileName,
      size_bytes: fileBuffer ? fileBuffer.length : 0,
      owner_id: userId,
      content_type: contentType || "application/octet-stream",
      storage_provider: "mock",
      storage_bucket: config.storage.bucket || "backup-files",
      storage_key: `files/${fileName}`,
    }, options);
  }

  const formData = new FormData();
  const blob = new Blob([fileBuffer], { type: contentType || "application/octet-stream" });
  formData.append("file", blob, fileName);
  formData.append("user_id", String(userId));
  formData.append("file_name", fileName);
  if (locationId) formData.append("location_id", String(locationId));
  if (policyId) formData.append("policy_id", String(policyId));

  const headers = makeHeaders(user || { userId, role }, options);
  delete headers["Content-Type"];

  if (!options.idempotencyKey) {
    const err = new Error(
      "An Idempotency-Key is required for Team C file uploads."
    );
    err.status = 400;
    err.code = "VALIDATION_ERROR";
    throw err;
  }

  headers["Idempotency-Key"] = String(options.idempotencyKey);

  const res = await request(`${config.teamC.baseUrl}/api/v1/files`, {
    method: "POST",
    headers,
    body: formData,
  });

  const payload = unwrapResponse(res);

  if (!payload || (payload.file_id === undefined && payload.id === undefined)) {
    const err = new Error("Team C upload response missing authoritative file_id.");
    err.status = 502;
    err.code = "UPSTREAM_FAILURE";
    err.details = ["Upstream payload does not contain required file_id field."];
    throw err;
  }

  const fileId = payload.file_id !== undefined ? payload.file_id : payload.id;
  const objectKey = payload.object_key;

  if (!objectKey) {
    const err = new Error("Team C upload response missing authoritative object_key.");
    err.status = 502;
    err.code = "UPSTREAM_FAILURE";
    err.details = ["Upstream payload does not contain required object_key field."];
    throw err;
  }

  return {
    file_id: fileId,
    object_key: objectKey,
    file_name: payload.file_name || payload.name || fileName,
    user_id: payload.user_id || payload.owner_id || userId,
    size_bytes: payload.size_bytes || (fileBuffer ? fileBuffer.length : 0),
    created_at: payload.created_at || payload.modified || new Date().toISOString(),
    ...payload,
  };
}


async function getRestores(userOrUserId, roleOrOptions, options = {}) {
  const { user, userId, role, options: opts } = resolveListArguments(
    userOrUserId,
    roleOrOptions,
    options
  );

  if (config.teamC.mode === "mock") {
    const scoped = role === "IT Admin" || role === "Auditor"
      ? restores
      : restores.filter((restore) => String(restore.user_id) === String(userId));
    return filterAndPaginateMock(
      scoped,
      opts,
      ["user_id", "backup_id", "commit_status"]
    );
  }

  const query = buildListQuery(
    opts,
    ["user_id", "backup_id", "commit_status"],
    user,
    userId
  );
  const response = await request(
    `${config.teamC.baseUrl}/api/v1/restores${query ? `?${query}` : ""}`,
    { headers: makeHeaders(user || { userId, role }, opts) }
  );
  const payload = unwrapResponse(response);
  const items = extractItems(payload, ["items", "restores"]);
  return { ...(payload && !Array.isArray(payload) ? payload : {}), items };
}


module.exports = {
  getFiles,
  getFile,
  updateFile,
  deleteFile,
  getFileVersions,
  getFileRetention,
  getVersionChunks,
  registerFile,
  uploadFileMultipart,
  getBackups,
  getBackup,
  createBackup,
  cancelBackup,
  getRestores,
  getRestore,
  createRestore,
  commitRestore,
  downloadRestore,
  getStorageReport,
  getAuditLog,
  getUsers,
  getUser,
  verifyCredentials,
  createUser,
  updateUser,
  updateUserStatus,
  resetPassword,
  changePassword,
};
