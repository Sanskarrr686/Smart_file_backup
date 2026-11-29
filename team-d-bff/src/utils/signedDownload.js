const crypto = require("crypto");

function createSignature(bucket, key, expires, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(`${bucket}\n${key}\n${expires}`)
    .digest("hex");
}

function verifySignature({ bucket, key, expires, signature, secret }) {
  const expiry = Number(expires);
  if (
    typeof bucket !== "string" ||
    !bucket ||
    typeof key !== "string" ||
    !key ||
    !Number.isInteger(expiry) ||
    expiry <= Math.floor(Date.now() / 1000) ||
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/i.test(signature)
  ) {
    return false;
  }

  const expected = Buffer.from(
    createSignature(bucket, key, expiry, secret),
    "hex"
  );
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length &&
    crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  createSignature,
  verifySignature,
};
