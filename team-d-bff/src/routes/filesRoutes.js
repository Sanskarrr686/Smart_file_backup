// src/routes/filesRoutes.js

const express = require("express");
const router = express.Router();
const filesController = require("../controllers/filesController");
const auth = require("../middleware/auth");
const roleGuard = require("../middleware/roleGuard");
const { uploadSingle } = require("../middleware/upload");
const config = require("../config/env");
const { verifySignature } = require("../utils/signedDownload");

function downloadAccess(req, res, next) {
  const bucket = req.query.bucket || (config.storage && config.storage.bucket) || "backup-files";
  const signedDownloadAuthorized = verifySignature({
    bucket,
    key: req.query.key,
    expires: req.query.expires,
    signature: req.query.signature,
    secret: config.jwtSecret,
  });

  if (signedDownloadAuthorized) {
    req.signedDownloadAuthorized = true;
    return next();
  }

  return auth(req, res, () =>
    roleGuard(["Employee", "IT Admin", "Auditor"])(req, res, next)
  );
}

router.get("/files", auth, roleGuard(["Employee", "IT Admin", "Auditor"]), filesController.listFiles);
router.post("/files/upload", auth, roleGuard(["Employee", "IT Admin"]), uploadSingle("file"), filesController.uploadFile);
router.get("/files/download", downloadAccess, filesController.downloadFile);
router.get("/files/:fileId", auth, roleGuard(["Employee", "IT Admin", "Auditor"]), filesController.getFile);
router.get("/files/:fileId/download-url", auth, roleGuard(["Employee", "IT Admin", "Auditor"]), filesController.getDownloadUrl);
router.get("/files/:fileId/versions", auth, roleGuard(["Employee", "IT Admin", "Auditor"]), filesController.getVersions);
router.post("/verify/preview", auth, roleGuard(["Employee", "IT Admin", "Auditor"]), filesController.verifyPreview);

module.exports = router;
