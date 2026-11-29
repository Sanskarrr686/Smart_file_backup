// frontend/src/pages/Backups.jsx
import React, { useEffect, useState } from "react";
import { api } from "../services/api";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Badge } from "../components/common/Badge";
import { Button } from "../components/common/Button";
import { Modal } from "../components/common/Modal";
import { SkeletonTable } from "../components/common/Skeleton";
import { StateMessage } from "../components/common/StateMessage";
import { useToast } from "../components/common/Toast";
import { Plus, RefreshCw, ShieldCheck } from "lucide-react";

// NEW: the real Team A job state, taken from what Team C reports
function getTeamAState(b) {
  return String(b.team_a?.state ?? b.team_a_job_state ?? "").toUpperCase();
}

// NEW: true when Team C says the backup is done but Team A's job did not succeed
function hasMismatch(b) {
  const done = ["COMPLETED", "COMMITTED"].includes(String(b.state).toUpperCase());
  return done && ["CANCELLED", "FAILED", "ERROR"].includes(getTeamAState(b));
}

// NEW: integrity result from Team B, as stored by Team C
function getIntegrity(b) {
  const status =
    b.team_b_manifest_status ??
    b.verification_info?.status ??
    b.verification_info?.state ??
    null;
  const error = b.team_b_manifest_error ?? null;
  const s = String(status ?? "").toUpperCase();
  let color = "var(--text-muted)";
  if (["VERIFIED", "COMPLETED", "READY", "STORED", "SUCCESS"].includes(s)) color = "var(--success)";
  if (["FAILED", "ERROR", "CORRUPTED"].includes(s)) color = "var(--danger)";
  return { label: status ?? "Not reported", error, color };
}

export function Backups() {
  const [backups, setBackups] = useState([]);
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [historyUnavailable, setHistoryUnavailable] = useState(null);
  const [filesError, setFilesError] = useState(null);

  // New Backup Modal
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedFileId, setSelectedFileId] = useState("");
  const [createLoading, setCreateLoading] = useState(false);

  const { user } = useAuth();
  const { addToast } = useToast();

  const isAuditor = user?.role === "Auditor";

  const fetchBackups = async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    setHistoryUnavailable(null);
    setFilesError(null);
    const [backupResult, filesResult] = await Promise.allSettled([
      api.getBackups(),
      api.getFiles(),
    ]);

    if (backupResult.status === "rejected") {
      setError(backupResult.reason?.message || "Failed to load backups list.");
      setBackups([]);
    } else if (backupResult.value?.upstream_unavailable) {
      setBackups([]);
      setHistoryUnavailable(
        backupResult.value.reason || "Backup history is unavailable."
      );
    } else {
      const items = backupResult.value?.items;
      if (Array.isArray(items)) {
        setBackups(items.filter((backup) => backup && typeof backup === "object"));
      } else {
        setBackups([]);
        setError("The server returned an invalid backup-list response.");
      }
    }

    if (filesResult.status === "rejected") {
      setFiles([]);
      setFilesError(filesResult.reason?.message || "File list unavailable.");
    } else {
      const items = filesResult.value?.items;
      if (Array.isArray(items)) {
        setFiles(items.filter((file) => file && typeof file === "object"));
      } else {
        setFiles([]);
        setFilesError("The server returned an invalid file-list response.");
      }
    }

    setLoading(false);
  };

  useEffect(() => {
    fetchBackups();
  }, []);

  // Refresh every 5 seconds while Team C or Team A still reports an active job
  useEffect(() => {
    const active = backups.some(
      (b) =>
        ["QUEUED", "RUNNING", "PENDING"].includes(String(b.state).toUpperCase()) ||
        ["SCHEDULED", "QUEUED", "RUNNING", "REQUESTED"].includes(getTeamAState(b))
    );
    if (!active) return;
    const timer = setInterval(() => fetchBackups(true), 5000);
    return () => clearInterval(timer);
  }, [backups]);

  const handleCreateBackup = async (e) => {
    e.preventDefault();
    if (!selectedFileId) {
      addToast("Please select a file to backup.", "error");
      return;
    }

    const targetFile = files.find(
      (f) => String(f.file_id) === String(selectedFileId)
    );
    const fileName = targetFile
      ? (targetFile.name ?? targetFile.file_name ?? "backup.bin")
      : "backup.bin";
    const idempotencyKey = `idem_bkp_${selectedFileId}_${Date.now()}`;

    setCreateLoading(true);
    try {
      const newBackup = await api.createBackup(selectedFileId, fileName, idempotencyKey);
      addToast(`Backup operation queued (ID: ${newBackup.backup_id})`, "success");
      setIsModalOpen(false);
      setSelectedFileId("");
      fetchBackups();
    } catch (err) {
      const isTeamA =
        err.code === "TEAM_A_SCHEDULING_FAILED" ||
        /schedul/i.test(err.message || "");
      addToast(
        isTeamA
          ? "Team A's scheduler failed to accept this backup. Please contact Team A."
          : err.message || "Failed to create backup.",
        "error"
      );
    } finally {
      setCreateLoading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Backup Operations"
        subtitle="Historical backup jobs, deduplication status, and manual backup triggers."
        action={
          <div style={{ display: "flex", gap: 10 }}>
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => fetchBackups()}>
              Refresh
            </Button>
            {!isAuditor && (
              <Button variant="primary" size="sm" icon={Plus} onClick={() => setIsModalOpen(true)}>
                Start Backup
              </Button>
            )}
          </div>
        }
      />

      <Card>
        {loading ? (
          <SkeletonTable rows={5} />
        ) : error ? (
          <StateMessage type="error" message={error} onRetry={() => fetchBackups()} />
        ) : historyUnavailable ? (
          <StateMessage
            type="warning"
            title="Backup History Unavailable"
            message={historyUnavailable}
          />
        ) : backups.length === 0 ? (
          <StateMessage title="No Backups Found" message="No backup operations have been executed yet." />
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Backup ID</th>
                  <th>File Name</th>
                  <th>User ID</th>
                  <th>Status</th>
                  <th>Integrity Verification</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => {
                  const teamA = getTeamAState(b);
                  const mismatch = hasMismatch(b); // NEW
                  const integrity = getIntegrity(b); // NEW
                  return (
                    <tr key={b.backup_id}>
                      <td style={{ fontFamily: "monospace", fontWeight: 700 }}>{b.backup_id}</td>
                      <td style={{ fontWeight: 600 }}>{b.file_name}</td>
                      <td style={{ fontFamily: "monospace", fontSize: 12 }}>{b.user_id}</td>
                      <td>
                        <Badge
                          variant={
                            mismatch
                              ? "warning" // NEW: don't show green when Team A disagrees
                              : b.state === "COMPLETED" || b.state === "COMMITTED"
                              ? "success"
                              : b.state === "FAILED"
                              ? "danger"
                              : "warning"
                          }
                        >
                          {b.state}
                        </Badge>
                        {/* NEW: real Team A job state */}
                        {teamA && (
                          <div
                            style={{
                              fontSize: 12,
                              marginTop: 4,
                              color: mismatch ? "var(--danger)" : "var(--text-muted)",
                            }}
                          >
                            Team A job: {teamA}
                          </div>
                        )}
                        {mismatch && (
                          <div style={{ fontSize: 12, color: "var(--danger)" }}>
                            Marked complete by Team C, but Team A's job did not finish.
                          </div>
                        )}
                        {b.state === "FAILED" && (
                          <div style={{ fontSize: 12, color: "var(--danger)", marginTop: 4 }}>
                            {b.failure_reason ?? b.error_message ?? b.error ?? "Team A reported a failure."}
                          </div>
                        )}
                      </td>
                      <td>
                        {/* NEW: Team B's real result instead of always "Not reported" */}
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: 13,
                            color: integrity.color,
                          }}
                        >
                          <ShieldCheck size={14} />
                          {integrity.label}
                        </span>
                        {integrity.error && (
                          <div
                            title={integrity.error}
                            style={{
                              fontSize: 12,
                              color: "var(--danger)",
                              marginTop: 4,
                              maxWidth: 260,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {integrity.error}
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                        {(() => {
                          // CHANGED: created_at is confirmed as Team C's real field
                          const raw = b.created_at ?? b.date ?? b.requested_at ?? b.started_at;
                          const d = raw ? new Date(raw) : null;
                          return d && !isNaN(d) ? d.toLocaleString() : "—";
                        })()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Start Backup Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title="Start New Backup Job"
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={createLoading} onClick={handleCreateBackup}>
              Execute Backup
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreateBackup}>
          {filesError && (
            <p role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>
              File selection is unavailable: {filesError}
            </p>
          )}
          <div className="form-group">
            <label className="form-label">Select File for Backup</label>
            <select
              className="form-control"
              value={selectedFileId}
              onChange={(e) => setSelectedFileId(e.target.value)}
            >
              <option value="">-- Choose a file --</option>
              {files.map((f) => (
                <option key={f.file_id} value={f.file_id}>
                  {f.name ?? f.file_name ?? "Unnamed file"} (
                  {f.size_kb
                    ? `${(f.size_kb / 1024).toFixed(2)} MB`
                    : f.size_bytes
                    ? `${(f.size_bytes / 1024 / 1024).toFixed(2)} MB`
                    : "N/A"}
                  )
                </option>
              ))}
            </select>
          </div>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 8 }}>
            Note: Requests use client-side Idempotency Keys to guarantee duplicate operations are never triggered.
          </p>
        </form>
      </Modal>
    </div>
  );
}