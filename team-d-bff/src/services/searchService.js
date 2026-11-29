// src/services/searchService.js

const db = require("../utils/db");

function safeText(value) {
  return String(value ?? "").trim().toLowerCase();
}

async function globalSearch(query, user) {
  const q = safeText(query);
  if (!q) {
    return { files: [], backups: [], restores: [] };
  }

  const role = user ? user.role : "Employee";
  const userId = user ? user.user_id : null;

  let allFiles = Array.isArray(db.data.files) ? db.data.files : [];
  let allBackups = Array.isArray(db.data.backups) ? db.data.backups : [];
  let allRestores = Array.isArray(db.data.restores) ? db.data.restores : [];

  if (role === "Employee" && userId) {
    allFiles = allFiles.filter((f) => String(f?.owner_id ?? "") === String(userId));
    allBackups = allBackups.filter((b) => String(b?.user_id ?? "") === String(userId));
    allRestores = allRestores.filter((r) => String(r?.user_id ?? "") === String(userId));
  }

  const matchingFiles = allFiles.filter((f) => {
    if (!f || typeof f !== "object") return false;
    return [f.file_id, f.name, f.file_name].some((value) =>
      safeText(value).includes(q)
    );
  });

  const matchingBackups = allBackups.filter((b) => {
    if (!b || typeof b !== "object") return false;
    return [b.backup_id, b.file_id, b.file_name].some((value) =>
      safeText(value).includes(q)
    );
  });

  const matchingRestores = allRestores.filter((r) => {
    if (!r || typeof r !== "object") return false;
    return [r.restore_id, r.file_id, r.version_id].some((value) =>
      safeText(value).includes(q)
    );
  });

  return {
    files: matchingFiles,
    backups: matchingBackups,
    restores: matchingRestores,
  };
}

module.exports = {
  globalSearch,
};
