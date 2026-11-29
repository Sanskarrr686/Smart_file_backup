// run: node check-storage.js
require("dotenv").config();
const Minio = require("minio");

const u = new URL(process.env.STORAGE_ENDPOINT);
const client = new Minio.Client({
  endPoint: u.hostname,
  port: u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80),
  useSSL: u.protocol === "https:",
  accessKey: process.env.STORAGE_ACCESS_KEY,
  secretKey: process.env.STORAGE_SECRET_KEY,
  region: process.env.STORAGE_REGION,
});

const bucket = process.env.STORAGE_BUCKET;
const key = "users/40/files/d5a95045-1c9e-4cf7-a319-e10cf065db4a/ROSS_Lab_rubrics.pdf";

console.log("Team D endpoint:", process.env.STORAGE_ENDPOINT);
console.log("Team D bucket  :", JSON.stringify(bucket), "(error mentioned 'smart-file-backup')");

(async () => {
  try {
    console.log("\nstatObject:", await client.statObject(bucket, key));
  } catch (e) {
    console.log("\nstatObject FAILED:", e.code || e.name, "-", e.message);
  }

  console.log("\nObjects under users/40/ in Team D's bucket:");
  let n = 0;
  const stream = client.listObjectsV2(bucket, "users/40/", true);
  stream.on("data", (o) => { if (n++ < 20) console.log(" ", o.name, o.size); });
  stream.on("error", (e) => console.log("LIST FAILED:", e.code || e.name, "-", e.message));
  stream.on("end", () => console.log(n === 0 ? "  (none found)" : `  total: ${n}`));
})();