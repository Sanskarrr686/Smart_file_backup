// src/controllers/restoreController.js

const restoreService = require("../services/restoreService");
const { success } = require("../utils/response");

exports.listRestores = async (req, res, next) => {
  try {
    const result = await restoreService.listRestores(req.user, {
      ...req.query,
      correlationId: req.correlationId,
    });
    return success(res, result);
  } catch (err) {
    next(err);
  }
};

exports.getRestore = async (req, res, next) => {
  try {
    const { restoreId } = req.params;
    const restore = await restoreService.getRestoreById(restoreId, req.user);
    return success(res, restore);
  } catch (err) {
    next(err);
  }
};


exports.createRestore = async (req, res, next) => {
  try {
    const { fileId, versionId } = req.params;

    const restoreOp = await restoreService.createRestore(
      fileId,
      versionId,
      req.user,
      {
        user: req.user,
        userId: req.user.user_id,
        role: req.user.role,
        correlationId: req.correlationId,
      }
    );

    return success(res, restoreOp, 201);
  } catch (err) {
    next(err);
  }
};


exports.retryRestore = async (req, res, next) => {
  try {
    const { restoreId } = req.params;
    const restore = await restoreService.retryRestore(restoreId, req.user);
    return success(res, restore, 200);
  } catch (err) {
    next(err);
  }
};


exports.downloadRestore = async (req, res, next) => {
  try {
    const { restoreId } = req.params;
    const file = await restoreService.downloadRestore(restoreId, req.user, {
      correlationId: req.correlationId,
    });
    res.setHeader("Content-Type", file.contentType);
    if (file.contentDisposition) res.setHeader("Content-Disposition", file.contentDisposition);
    res.setHeader("Content-Length", file.buffer.length);
    return res.send(file.buffer);
  } catch (err) {
    next(err);
  }
};
