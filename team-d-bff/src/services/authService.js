
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const teamCClient = require("../clients/teamCClient");
const usersMock = require("../mocks/users");
const config = require("../config/env");

function generateJwtToken(user) {
  return jwt.sign(
    {
      user_id: user.user_id,
      role: user.role,
      teamC_user_id: user.teamC_user_id ?? user.user_id,
      teamC_role: user.teamC_role ?? user.role,
    },
    config.jwtSecret,
    { expiresIn: "8h" }
  );
}

function makeError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function login(username, password) {
  if (!username || !password) {
    throw makeError(
      "Username and password are required.",
      400,
      "VALIDATION_ERROR"
    );
  }

  let user;

  if (config.teamC.mode === "mock") {
    const mockUser = usersMock.find((u) => u.username === username);

    if (!mockUser) {
      throw makeError(
        "Username or password is incorrect.",
        401,
        "INVALID_CREDENTIALS"
      );
    }

    const isHashedPassword =
      typeof mockUser.password === "string" &&
      /^\$2[aby]\$/.test(mockUser.password);

    const isValidPassword = isHashedPassword
      ? bcrypt.compareSync(password, mockUser.password)
      : mockUser.password === password;

    if (!isValidPassword) {
      throw makeError(
        "Username or password is incorrect.",
        401,
        "INVALID_CREDENTIALS"
      );
    }

    if (mockUser.status === "DISABLED") {
      throw makeError(
        "User account is disabled.",
        403,
        "ACCOUNT_DISABLED"
      );
    }

    user = mockUser;
  } else {
    let result;

    try {
      result = await teamCClient.verifyCredentials(username, password);
    } catch (err) {
      const upstreamCode =
        err.upstreamData?.error?.code ??
        err.upstreamData?.code ??
        err.code;

      if (err.status === 429 || upstreamCode === "TOO_MANY_ATTEMPTS") {
        throw makeError(
          "Too many login attempts. Please wait and try again.",
          429,
          "TOO_MANY_ATTEMPTS"
        );
      }

      if (err.status === 401 && upstreamCode === "INVALID_CREDENTIALS") {
        throw makeError(
          "Username or password is incorrect.",
          401,
          "INVALID_CREDENTIALS"
        );
      }

      if (err.status === 403 && upstreamCode === "USER_DISABLED") {
        throw makeError(
          "User account is disabled.",
          403,
          "ACCOUNT_DISABLED"
        );
      }

      throw err;
    }

    const verifiedUser = result?.data ?? result;

    if (
      !verifiedUser ||
      verifiedUser.user_id == null ||
      !verifiedUser.username ||
      !verifiedUser.role
    ) {
      throw makeError(
        "Team C returned an invalid credential-verification response.",
        502,
        "UPSTREAM_INVALID_RESPONSE"
      );
    }

    if (verifiedUser.is_active === false) {
      throw makeError(
        "User account is disabled.",
        403,
        "ACCOUNT_DISABLED"
      );
    }

    const teamCId = Number(verifiedUser.user_id);

    if (
      !Number.isInteger(teamCId) ||
      teamCId <= 0 ||
      !["Employee", "IT Admin", "Auditor"].includes(verifiedUser.role)
    ) {
      throw makeError(
        "Team C returned an invalid user ID or role.",
        502,
        "UPSTREAM_INVALID_RESPONSE"
      );
    }

    // Keep Team C's identity separate from Team D's identity.
    // Do not invent a Team D user ID from Team C's numeric ID.
    user = {
      user_id: `teamc:${teamCId}`,
      teamC_user_id: teamCId,
      teamC_role: verifiedUser.role,
      username: verifiedUser.username,
      name: verifiedUser.name || verifiedUser.username,
      role: verifiedUser.role,
      status: "ACTIVE",
    };
  }

  const token = generateJwtToken(user);

  const safeUser = {
    user_id: user.user_id,
    name: user.name || user.username,
    username: user.username,
    role: user.role,
    status: user.status || "ACTIVE",
  };

  return { token, user: safeUser };
}

async function changePassword(userId, currentPassword, newPassword) {
  if (!currentPassword || !newPassword) {
    throw makeError(
      "Current password and new password are required.",
      400,
      "VALIDATION_ERROR"
    );
  }

  if (newPassword.length < 6) {
    throw makeError(
      "New password must be at least 6 characters long.",
      400,
      "VALIDATION_ERROR"
    );
  }

  const result = await teamCClient.changePassword(
    userId,
    currentPassword,
    newPassword
  );

  if (!result.success) {
    if (result.reason === "INVALID_CURRENT_PASSWORD") {
      throw makeError(
        "Current password is incorrect.",
        400,
        "INVALID_CURRENT_PASSWORD"
      );
    }

    throw makeError("User not found.", 404, "NOT_FOUND");
  }

  return { message: "Password updated successfully." };
}

module.exports = {
  login,
  changePassword,
};
