// src/storage/storageClient.js
// Storage client abstraction factory

const config = require("../config/env");
const mockStorage = require("./mockStorage");
const minioStorage = require("./minioStorage");

function getStorageAdapter() {
  const mode = (config.storage && config.storage.mode)
    ? config.storage.mode.toLowerCase()
    : "mock";
  // "real", "live", "minio", "s3" and "b2" all mean: use the real S3-compatible storage
  if (["real", "live", "minio", "s3", "b2"].includes(mode)) {
    return minioStorage;
  }
  return mockStorage;
}

module.exports = {
  uploadObject: (params) => getStorageAdapter().uploadObject(params),
  getObject: (params) => getStorageAdapter().getObject(params),
  getObjectMetadata: (params) => getStorageAdapter().getObjectMetadata(params),
  deleteObject: (params) => getStorageAdapter().deleteObject(params),
  objectExists: (params) => getStorageAdapter().objectExists(params),
  getSignedUrl: (params) => getStorageAdapter().getSignedUrl(params),
  getStorageRef: (params) => getStorageAdapter().getStorageRef(params),
  getAdapter: getStorageAdapter,
  mockStorage,
  minioStorage,
};
