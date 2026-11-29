// frontend/src/pages/Reports.jsx
import React, { useEffect, useState, useCallback } from "react";
import { api } from "../services/api";
import { useLiveStream } from "../hooks/useLiveStream";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Badge } from "../components/common/Badge";
import { Button } from "../components/common/Button";
import { SkeletonCard, SkeletonTable } from "../components/common/Skeleton";
import { StateMessage } from "../components/common/StateMessage";
import { BarChart3, Download, HardDrive, ShieldCheck, Database } from "lucide-react";

export function Reports() {
  const [activeTab, setActiveTab] = useState("storage");
  const [storageData, setStorageData] = useState(null);
  const [backupData, setBackupData] = useState(null);
  const [integrityData, setIntegrityData] = useState(null);
  const [reportErrors, setReportErrors] = useState({});

  const [loading, setLoading] = useState(true);

  const fetchReports = async (showLoading = true) => {
    if (showLoading) setLoading(true);
    const [storageResult, backupResult, integrityResult] =
      await Promise.allSettled([
        api.getStorageReport(),
        api.getBackupReport(),
        api.getIntegrityReport(),
      ]);

    const storage = storageResult.status === "fulfilled"
      ? storageResult.value
      : null;
    const backups = backupResult.status === "fulfilled"
      ? backupResult.value
      : null;
    const integrity = integrityResult.status === "fulfilled"
      ? integrityResult.value
      : null;

    setStorageData(storage);
    setBackupData(backups);
    setIntegrityData(integrity);
    setReportErrors({
      storage:
        storageResult.status === "rejected"
          ? storageResult.reason?.message || "Storage report unavailable."
          : storage?.available === false
            ? "Team C returned no supported storage usage fields."
            : null,
      backups:
        backupResult.status === "rejected"
          ? backupResult.reason?.message || "Backup report unavailable."
          : backups?.backups_available === false
            ? backups.backup_history_reason || "Backup history is unavailable."
            : null,
      integrity:
        integrityResult.status === "rejected"
          ? integrityResult.reason?.message || "Integrity report unavailable."
          : integrity?.available === false
            ? integrity.reason || "Integrity results are unavailable."
            : null,
    });
    if (showLoading) setLoading(false);
  };

  const handleLiveEvent = useCallback((event) => {
    if (["backup_updated", "restore_updated", "file_uploaded"].includes(event.type)) {
      fetchReports(false);
    }
  }, []);

  const dedupRows = integrityData?.deduplication_results || [];
  const verificationErrors = integrityData?.verification_errors || [];
  const dedupOriginalBytes = dedupRows.reduce(
    (sum, row) => sum + (Number(row.original_size ?? row.original_bytes) || 0),
    0
  );
  const dedupSavedBytes = dedupRows.reduce(
    (sum, row) => sum + (Number(row.bytes_saved ?? ((Number(row.original_size) || 0) - (Number(row.delta_size) || 0))) || 0),
    0
  );
  const dedupSavingsPct = dedupOriginalBytes > 0
    ? (dedupSavedBytes / dedupOriginalBytes) * 100
    : null;

  useLiveStream(handleLiveEvent);

  useEffect(() => {
    fetchReports(true);
  }, []);

  const exportCSV = () => {
    const columns = [
      "Section", "Record ID", "User ID", "Backup ID", "File ID", "File Name",
      "Version ID", "Status", "Manifest Status", "Timestamp", "Location",
      "Capacity GB", "Used GB", "Available GB", "Utilization Percent",
      "Total Chunks", "Unique Chunks", "Duplicate Chunks", "Verified Chunks",
      "Corrupted Chunks", "Original Bytes", "Stored Bytes", "Bytes Saved",
      "Savings Percent", "Expected Merkle Root", "Actual Merkle Root", "Details",
    ];
    const csvCell = (value) => {
      const text = value == null ? "" : String(value);
      return `"${text.replace(/"/g, '""')}"`;
    };
    const rows = [];
    const addRow = (section, record, fields = {}) => rows.push({
      Section: section,
      "Record ID": record.restore_id ?? record.backup_id ?? record.location_id ?? "",
      "User ID": record.user_id,
      "Backup ID": record.backup_id,
      "File ID": record.file_id,
      "File Name": record.file_name,
      "Version ID": record.version_id,
      Status: record.state ?? record.status,
      "Manifest Status": record.manifest_status ?? record.team_b_manifest_status,
      Timestamp: record.requested_at ?? record.committed_at ?? record.created_at ?? record.date,
      Location: record.path ?? record.location,
      "Capacity GB": record.capacity_gb,
      "Used GB": record.used_gb ?? (record.used_bytes != null ? Number(record.used_bytes) / 1024 ** 3 : undefined),
      "Available GB": record.available_bytes != null ? Number(record.available_bytes) / 1024 ** 3 : undefined,
      "Utilization Percent": record.utilization_percent,
      "Total Chunks": record.total_chunks,
      "Unique Chunks": record.unique_chunks,
      "Duplicate Chunks": record.duplicate_chunks,
      "Verified Chunks": record.verified_chunk_count ?? (Array.isArray(record.verified_chunks) ? record.verified_chunks.length : record.verified_chunks),
      "Corrupted Chunks": record.corrupted_chunk_count ?? (Array.isArray(record.corrupted_chunks) ? record.corrupted_chunks.length : record.corrupted_chunks),
      "Original Bytes": record.original_size ?? record.original_bytes,
      "Stored Bytes": record.delta_size ?? record.stored_bytes,
      "Bytes Saved": record.bytes_saved,
      "Savings Percent": typeof record.savings_ratio === "number" ? record.savings_ratio * 100 : undefined,
      "Expected Merkle Root": record.expected_merkle_root,
      "Actual Merkle Root": record.actual_merkle_root ?? record.merkle_root,
      Details: JSON.stringify({ ...record, ...fields }),
    });

    (storageData?.locations || (storageData ? [storageData] : [])).forEach((row) => addRow("Storage", row));
    (backupData?.backups || []).forEach((row) => addRow("Backup", row));
    (integrityData?.backup_manifest_results || []).forEach((row) => addRow("Backup Manifest", row));
    (integrityData?.deduplication_results || []).forEach((row) => addRow("Deduplication", row));
    (integrityData?.verification_results || []).forEach((row) => addRow("Integrity Verification", row));
    (integrityData?.pending_backups || []).forEach((row) => addRow("Pending Backup", row));
    addRow("Report Summary", { report: "System Report" }, {
      storageData,
      backupSummary: backupData,
      integritySummary: integrityData,
      errors: reportErrors,
    });

    const csv = [columns, ...rows.map((row) => columns.map((column) => row[column]))]
      .map((row) => row.map(csvCell).join(","))
      .join("\r\n");
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `system_report_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div>
      <PageHeader
        title="Enterprise System Reports"
        subtitle="Analytical insights into storage utilization, job scheduling, and chunk integrity."
        action={
          <Button
            variant="secondary"
            size="sm"
            icon={Download}
            onClick={exportCSV}
          >
            Export Report Data
          </Button>
        }
      />

      {/* Navigation Tabs */}
      <div style={{ display: "flex", gap: 10, marginBottom: 20 }}>
        <button
          className={`btn ${activeTab === "storage" ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setActiveTab("storage")}
        >
          <HardDrive size={16} />
          Storage Report
        </button>
        <button
          className={`btn ${activeTab === "backups" ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setActiveTab("backups")}
        >
          <Database size={16} />
          Backup Activity
        </button>
        <button
          className={`btn ${activeTab === "integrity" ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setActiveTab("integrity")}
        >
          <ShieldCheck size={16} />
          Integrity & Dedup
        </button>
      </div>

      {loading ? (
        <div>
          <div className="kpi-grid">
            <SkeletonCard />
            <SkeletonCard />
          </div>
          <SkeletonTable rows={4} />
        </div>
      ) : (
        <div>
          {/* TAB 1: STORAGE REPORT */}
          {activeTab === "storage" && (
            <div>
              <div className="kpi-grid" style={{ marginBottom: 20 }}>
                <Card>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Storage Consumed</div>
                  <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
                    {typeof storageData?.used_gb === "number"
                      ? `${storageData.used_gb.toFixed(2)} GB`
                      : "N/A"}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                    Total Capacity: {typeof storageData?.total_gb === "number"
                      ? `${storageData.total_gb.toFixed(2)} GB`
                      : "N/A"}
                  </div>
                </Card>
                <Card>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Deduplication Savings</div>
                  <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: "var(--success)" }}>
                    {dedupSavingsPct !== null ? `${dedupSavingsPct.toFixed(2)}%` : "N/A"}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                    Overall deduplication ratio
                  </div>
                </Card>
              </div>

              {reportErrors.storage && (
                <StateMessage
                  type="warning"
                  title="Storage Metric Unavailable"
                  message={reportErrors.storage}
                />
              )}

              <Card title="Storage Usage by Location" icon={BarChart3}>
                {storageData?.locations && storageData.locations.length > 0 ? (
                  <div className="table-container">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Storage Location</th>
                          <th>Used</th>
                          <th>Capacity</th>
                          <th>Available</th>
                          <th>Utilization</th>
                        </tr>
                      </thead>
                      <tbody>
                        {storageData.locations.map((item, i) => (
                          <tr key={item.location_id ?? i}>
                            <td>{item.path || item.location || item.location_id || "Storage"}</td>
                            <td>{(Number(item.used_bytes || 0) / 1024 ** 3).toFixed(3)} GB</td>
                            <td>{Number(item.capacity_gb || 0).toFixed(2)} GB</td>
                            <td>{(Number(item.available_bytes || 0) / 1024 ** 3).toFixed(3)} GB</td>
                            <td>{Number(item.utilization_percent || 0).toFixed(2)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <StateMessage message="No storage usage is recorded for this account yet." />
                )}
              </Card>
            </div>
          )}

          {/* TAB 2: BACKUP ACTIVITY REPORT */}
          {activeTab === "backups" && (
            <div>
              {reportErrors.backups && (
                <StateMessage
                  type="warning"
                  title="Backup History Unavailable"
                  message={reportErrors.backups}
                />
              )}
              <div className="kpi-grid" style={{ marginBottom: 20 }}>
                <Card>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Total Executed Backups</div>
                  <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>{backupData?.total_backups ?? "N/A"}</div>
                </Card>
                <Card>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Completed Backups</div>
                  <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: "var(--success)" }}>
                    {backupData?.completed ?? "N/A"}
                  </div>
                </Card>
                <Card>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Failed Jobs</div>
                  <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: "var(--danger)" }}>
                    {backupData?.failed ?? "N/A"}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {/* TAB 3: INTEGRITY REPORT */}
          {activeTab === "integrity" && (
            <div>
              {reportErrors.integrity && (
                <StateMessage
                  type="warning"
                  title="Integrity Results Unavailable"
                  message={reportErrors.integrity}
                />
              )}
              {verificationErrors.length > 0 && (
                <StateMessage
                  type="warning"
                  title="Some Integrity Checks Could Not Complete"
                  message={`${verificationErrors.length} backup verification(s) failed. ${verificationErrors
                    .slice(0, 3)
                    .map((item) => `Backup ${item.backup_id}: ${item.reason}`)
                    .join(" ")}${verificationErrors.length > 3 ? " See the report data for remaining failures." : ""}`}
                />
              )}
              <Card title="Per Backup Deduplication" icon={Database}>
                {dedupRows.length > 0 ? (
                  <div className="table-container">
                    <table className="data-table">
                      <thead><tr><th>Backup ID</th><th>File</th><th>Version</th><th>Total Chunks</th><th>Unique Chunks</th><th>Duplicate Chunks</th><th>Bytes Saved</th><th>Dedup Savings</th></tr></thead>
                      <tbody>{dedupRows.map((row, i) => (
                        <tr key={`${row.backup_id}-${i}`}>
                          <td style={{ fontFamily: "monospace" }}>{row.backup_id}</td>
                          <td>{row.file_name ?? row.file_id ?? "N/A"}</td>
                          <td>{row.version_id ?? "N/A"}</td>
                          <td>{row.total_chunks ?? "N/A"}</td>
                          <td>{row.unique_chunks ?? "N/A"}</td>
                          <td>{row.duplicate_chunks ?? "N/A"}</td>
                          <td>{Number(row.bytes_saved || 0).toLocaleString()}</td>
                          <td>{typeof row.savings_ratio === "number" ? `${(row.savings_ratio * 100).toFixed(2)}%` : "N/A"}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : (
                  <StateMessage message="No Team B deduplication manifests are available for completed backups yet." />
                )}
              </Card>
              <Card title="Chunk Verification & Merkle Verification" icon={ShieldCheck}>
                {integrityData?.verification_results && integrityData.verification_results.length > 0 ? (
                  <div className="table-container">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Backup ID</th>
                          <th>File</th>
                          <th>Expected Merkle Root</th>
                          <th>Actual Merkle Root</th>
                          <th>Total Chunks</th>
                          <th>Verified Chunks</th>
                          <th>Corrupted Chunks</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {integrityData.verification_results.map((res, i) => (
                          <tr key={i}>
                            <td style={{ fontFamily: "monospace" }}>{res.backup_id}</td>
                            <td>{res.file_name ?? res.file_id ?? "N/A"}</td>
                            <td style={{ fontFamily: "monospace", fontSize: 12 }}>
                              {res.expected_merkle_root ?? "N/A"}
                            </td>
                            <td style={{ fontFamily: "monospace", fontSize: 12 }}>
                              {res.actual_merkle_root ?? res.merkle_root ?? "N/A"}
                            </td>
                            <td>{res.total_chunks ?? "N/A"}</td>
                            <td>{res.verified_chunk_count ?? (Array.isArray(res.verified_chunks) ? res.verified_chunks.length : res.verified_chunks ?? "N/A")}</td>
                            <td>{res.corrupted_chunk_count ?? (Array.isArray(res.corrupted_chunks) ? res.corrupted_chunks.length : res.corrupted_chunks ?? "N/A")}</td>
                            <td>
                              <Badge
                                variant={
                                  res.verified === true && res.status === "VERIFIED"
                                    ? "success"
                                    : "danger"
                                }
                              >
                                {res.verified === true && res.status === "VERIFIED"
                                  ? "VERIFIED"
                                  : res.status === "FAILED" || res.verified === false
                                    ? "FAILED"
                                    : "UNVERIFIED"}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <StateMessage
                    title="No Integrity Results"
                    message="No Team B integrity results are available for the selected backup records."
                  />
                )}
              </Card>
              {integrityData?.pending_backups?.length > 0 && (
                <Card title="Completed Backups Waiting for Dedup Manifest" icon={Database}>
                  <div className="table-container">
                    <table className="data-table">
                      <thead><tr><th>Backup ID</th><th>State</th><th>Manifest Status</th></tr></thead>
                      <tbody>{integrityData.pending_backups.map((row, i) => (
                        <tr key={`${row.backup_id}-${i}`}>
                          <td style={{ fontFamily: "monospace" }}>{row.backup_id ?? "N/A"}</td>
                          <td>{row.state ?? "N/A"}</td>
                          <td>{row.manifest_status ?? "NOT_REQUESTED"}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </Card>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
