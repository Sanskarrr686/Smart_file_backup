const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../src/utils/db");
const { globalSearch } = require("../src/services/searchService");

test("searchService handles null and undefined fields without crashing", async () => {
  const originalData = JSON.parse(JSON.stringify(db.data));

  try {
    db.data.files = [
      { file_id: "f_900", owner_id: "u_101", name: "Budget Q1" },
      { file_id: "f_901", owner_id: "u_101" },
      { file_id: "f_902", owner_id: "u_102", name: "Payroll" },
    ];

    db.data.backups = [
      { backup_id: "b_1", file_id: "f_900", file_name: undefined, user_id: "u_101" },
      { backup_id: "b_2", file_id: "f_901", file_name: "Design final", user_id: "u_101" },
    ];

    db.data.restores = [
      { restore_id: "r_1", file_id: "f_900", version_id: null, user_id: "u_101" },
      { restore_id: "r_2", file_id: "f_901", version_id: "v7", user_id: "u_101" },
    ];

    const result = await globalSearch("v7", { role: "Employee", user_id: "u_101" });

    assert.deepEqual(result.files.map((f) => f.file_id), []);
    assert.deepEqual(result.backups.map((b) => b.backup_id), []);
    assert.deepEqual(result.restores.map((r) => r.restore_id), ["r_2"]);
  } finally {
    db.data = originalData;
  }
});
