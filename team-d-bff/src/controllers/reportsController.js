// src/controllers/reportsController.js

const reportService = require("../services/reportService");
const { success } = require("../utils/response");

exports.getStorageReport = async (req, res, next) => {
  try {
    const report = await reportService.getStorageReport(req.user, {
      correlationId: req.correlationId,
    });
    return success(res, report);
  } catch (err) {
    next(err);
  }
};

exports.getBackupReport = async (req, res, next) => {
  try {
    const report = await reportService.getBackupReport(req.user, {
      correlationId: req.correlationId,
    });
    return success(res, report);
  } catch (err) {
    next(err);
  }
};

exports.getIntegrityReport = async (req, res, next) => {
  try {
    const report = await reportService.getIntegrityReport(req.user, {
      correlationId: req.correlationId,
    });
    return success(res, report);
  } catch (err) {
    next(err);
  }
};
