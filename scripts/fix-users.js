// Repairs demo logins on an existing database:  node scripts/fix-users.js
// - Lists the users that really exist in MySQL
// - Checks the tables have all the columns Team C needs (old schema => tells you to recreate the DB)
// - Sets every account's password to Password@123, activates it, and adds admin1/employee1/employee2/auditor1 if missing
const path = require("path");
const c = require("./common");

const teamC = (m) => require(path.join(c.DIRS.c, "node_modules", m));
const dotenv = teamC("dotenv");
const mysql = teamC("mysql2/promise");
const bcrypt = teamC("bcryptjs");

dotenv.config({ path: path.join(c.DIRS.c, ".env") });

const REQUIRED = {
  users: ["username", "is_active", "password_hash"],
  files: ["upload_idempotency_key"],
  file_versions: ["object_key"],
  backup_jobs: ["backup_object_key", "team_b_manifest_status", "team_a_job_state"],
  restore_requests: ["restored_object_key", "error_message"],
};

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
  }).catch((e) => { console.error("Cannot connect to MySQL:", e.message); process.exit(1); });

  // 1. schema check
  const missing = [];
  for (const [table, cols] of Object.entries(REQUIRED)) {
    const [rows] = await conn.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]);
    const have = new Set(rows.map((r) => r.COLUMN_NAME));
    cols.filter((col) => !have.has(col)).forEach((col) => missing.push(`${table}.${col}`));
  }
  if (missing.length) {
    console.log("\nYour database was created from an OLD schema. Missing columns:\n  " + missing.join("\n  "));
    console.log("\nFix (this deletes the old demo data):");
    console.log("  1. In MySQL run:  DROP DATABASE smart_file_backup_system;");
    console.log("  2. In the VS Code terminal run:  npm run setup");
    await conn.end();
    process.exit(2);
  }

  // 2. users
  const hash = bcrypt.hashSync("Password@123", 10);
  await conn.query("UPDATE users SET password_hash = ?, is_active = 1", [hash]);

  const demo = [
    ["admin1", "IT Admin", "Asha IT Admin", "admin1@example.com"],
    ["employee1", "Employee", "Ravi Employee", "employee1@example.com"],
    ["employee2", "Employee", "Meera Employee", "employee2@example.com"],
    ["auditor1", "Auditor", "Karan Auditor", "auditor1@example.com"],
  ];
  await conn.query("INSERT IGNORE INTO roles (role_name) VALUES ('Employee'), ('IT Admin'), ('Auditor')");
  for (const [username, role, name, email] of demo) {
    const [[exists]] = await conn.query("SELECT COUNT(*) AS n FROM users WHERE username = ? OR email = ?", [username, email]);
    if (exists.n) continue;
    await conn.query(
      "INSERT INTO users (username, role_id, name, email, password_hash, is_active) SELECT ?, role_id, ?, ?, ?, 1 FROM roles WHERE role_name = ?",
      [username, name, email, hash, role]);
    console.log(`added ${username}`);
  }

  const [users] = await conn.query(
    "SELECT u.user_id, u.username, u.email, r.role_name, u.is_active FROM users u JOIN roles r ON r.role_id = u.role_id ORDER BY u.user_id");
  console.log("\nUsers now in the database (all have password  Password@123):");
  console.table(users);
  await conn.end();
})().catch((e) => { console.error("fix-users failed:", e.message); process.exit(1); });
