// src/controllers/userController.js

const userService = require("../services/userService");
const { success } = require("../utils/response");
const config = require("../config/env");

exports.listUsers = async (req, res, next) => {
  try {
    const items = await userService.listUsers(req.user, req.correlationId);
    return success(res, {
      items,
      capabilities: {
        adminPasswordReset: config.teamC.mode === "mock",
      },
    });
  } catch (err) {
    next(err);
  }
};

exports.getUser = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const user = await userService.getUserById(userId, req.correlationId);
    return success(res, user);
  } catch (err) {
    next(err);
  }
};


exports.createUser = async (req, res, next) => {
  try {
    const user = await userService.createUser(
      req.body,
      req.user,
      req.correlationId
    );

    return success(res, user, 201);
  } catch (err) {
    next(err);
  }
};


exports.updateUser = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const user = await userService.updateUser(
      userId,
      req.body,
      req.user,
      req.correlationId
    );
    return success(res, user);
  } catch (err) {
    next(err);
  }
};

exports.updateUserStatus = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { status } = req.body;
    const user = await userService.updateUserStatus(
      userId,
      status,
      req.user,
      req.correlationId
    );
    return success(res, user);
  } catch (err) {
    next(err);
  }
};

exports.resetPassword = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { password } = req.body;
    const user = await userService.resetPassword(
      userId,
      password,
      req.user,
      req.correlationId
    );
    return success(res, user);
  } catch (err) {
    next(err);
  }
};
