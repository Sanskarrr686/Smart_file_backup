// frontend/src/pages/Users.jsx
import React, { useEffect, useState } from "react";
import { api } from "../services/api";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Badge } from "../components/common/Badge";
import { Button } from "../components/common/Button";
import { Modal } from "../components/common/Modal";
import { SkeletonTable } from "../components/common/Skeleton";
import { StateMessage } from "../components/common/StateMessage";
import { useToast } from "../components/common/Toast";
import { UserPlus, KeyRound, UserCheck, UserX, RefreshCw } from "lucide-react";

export function Users() {
  const [usersList, setUsersList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [canResetPassword, setCanResetPassword] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [roleFilter, setRoleFilter] = useState("All");

  // Add User Modal State
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("Employee");
  const [password, setPassword] = useState("");
  const [addLoading, setAddLoading] = useState(false);

  // Reset Password Modal State
  const [resetTarget, setResetTarget] = useState(null);
  const [newResetPassword, setNewResetPassword] = useState("");
  const [resetLoading, setResetLoading] = useState(false);

  const { addToast } = useToast();

  const fetchUsers = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getUsers();
      if (!Array.isArray(res?.items)) {
        throw new Error("The server returned an invalid user list.");
      }
      setUsersList(res.items);
      setCanResetPassword(res?.capabilities?.adminPasswordReset === true);
    } catch (err) {
      setError(err.message || "Failed to load users list.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const filteredUsers = usersList.filter((user) => {
    const query = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !query ||
      [user.name, user.username, user.email, user.user_id]
        .some((value) => String(value ?? "").toLowerCase().includes(query));
    const matchesRole = roleFilter === "All" || user.role === roleFilter;
    return matchesSearch && matchesRole;
  });

  const handleCreateUser = async (e) => {
    e.preventDefault();
    if (!name.trim() || !username.trim() || !password.trim()) {
      addToast("Name, username, and temporary password are required.", "error");
      return;
    }

    setAddLoading(true);
    try {
      const newUser = await api.createUser(name, username, role, password, email);
      addToast(`User '${newUser.username}' created successfully!`, "success");
      setIsAddOpen(false);
      setName("");
      setUsername("");
      setEmail("");
      setRole("Employee");
      setPassword("");
      await fetchUsers();
    } catch (err) {
      if (err.code === "DUPLICATE_USERNAME") {
        addToast(`Username '${username}' is already taken.`, "error");
      } else {
        addToast(err.message || "Failed to create user.", "error");
      }
    } finally {
      setAddLoading(false);
    }
  };

  const handleToggleStatus = async (userObj) => {
    const targetStatus = userObj.status === "DISABLED" ? "ACTIVE" : "DISABLED";
    try {
      await api.updateUserStatus(userObj.user_id, targetStatus);
      addToast(`User status updated to ${targetStatus}.`, "success");
      await fetchUsers();
    } catch (err) {
      addToast(err.message || "Failed to update user status.", "error");
    }
  };

  const handleResetPassword = async () => {
    if (!newResetPassword.trim()) {
      addToast("Please enter a new password.", "error");
      return;
    }

    setResetLoading(true);
    try {
      await api.resetPassword(resetTarget.user_id, newResetPassword);
      addToast(`Password reset for user '${resetTarget.username}'!`, "success");
      setResetTarget(null);
      setNewResetPassword("");
    } catch (err) {
      addToast(err.message || "Failed to reset password.", "error");
    } finally {
      setResetLoading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="User Management"
        subtitle="Manage administrative user accounts, roles, access status, and passwords."
        action={
          <div style={{ display: "flex", gap: 10 }}>
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={fetchUsers}>
              Refresh
            </Button>
            <Button variant="primary" size="sm" icon={UserPlus} onClick={() => setIsAddOpen(true)}>
              Add User
            </Button>
          </div>
        }
      />

      <Card>
        {loading ? (
          <SkeletonTable rows={5} />
        ) : error ? (
          <StateMessage type="error" message={error} onRetry={fetchUsers} />
        ) : usersList.length === 0 ? (
          <StateMessage title="No Users Found" message="No user accounts configured." />
        ) : (
          <div>
            <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
              <input
                type="search"
                className="form-control"
                aria-label="Search users"
                placeholder="Search name, username, email, or ID"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{ flex: "1 1 260px" }}
              />
              <select
                className="form-control"
                aria-label="Filter users by role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                style={{ flex: "0 1 180px" }}
              >
                <option value="All">All Roles</option>
                <option value="Employee">Employee</option>
                <option value="Auditor">Auditor</option>
                <option value="IT Admin">IT Admin</option>
              </select>
            </div>
            {!canResetPassword && (
              <p style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 16 }}>
                Team C does not support profile or role editing, user deletion, or administrator password reset.
                Enable/disable and user creation are available.
              </p>
            )}
            {filteredUsers.length === 0 ? (
              <StateMessage
                title="No Matching Users"
                message="No users match the current search and role filter."
              />
            ) : (
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>User ID</th>
                      <th>Full Name</th>
                      <th>Username</th>
                      <th>Email</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>Created At</th>
                      <th style={{ textAlign: "right" }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((u) => (
                      <tr key={u.user_id}>
                        <td style={{ fontFamily: "monospace", fontWeight: 700 }}>{u.user_id}</td>
                        <td style={{ fontWeight: 600 }}>{u.name || "—"}</td>
                        <td>{u.username}</td>
                        <td>{u.email || "—"}</td>
                        <td>
                          <Badge
                            variant={
                              u.role === "IT Admin" ? "danger" : u.role === "Auditor" ? "info" : "success"
                            }
                          >
                            {u.role}
                          </Badge>
                        </td>
                        <td>
                          <Badge variant={u.status === "DISABLED" ? "danger" : "success"}>
                            {u.status}
                          </Badge>
                        </td>
                        <td style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                          {u.created_at ? new Date(u.created_at).toLocaleDateString() : "Not provided"}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div style={{ display: "inline-flex", gap: 6 }}>
                            <Button
                              variant="secondary"
                              size="sm"
                              icon={u.status === "DISABLED" ? UserCheck : UserX}
                              onClick={() => handleToggleStatus(u)}
                            >
                              {u.status === "DISABLED" ? "Enable" : "Disable"}
                            </Button>
                            {canResetPassword && (
                              <Button
                                variant="secondary"
                                size="sm"
                                icon={KeyRound}
                                onClick={() => setResetTarget(u)}
                              >
                                Reset Pass
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Add User Modal */}
      <Modal
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        title="Create New User Account"
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsAddOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={addLoading} onClick={handleCreateUser}>
              Create User
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreateUser}>
          <div className="form-group">
            <label className="form-label">Full Name</label>
            <input
              type="text"
              className="form-control"
              placeholder="e.g. Rahul Sharma"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Username</label>
            <input
              type="text"
              className="form-control"
              placeholder="e.g. employee2"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Email (optional)</label>
            <input
              type="email"
              className="form-control"
              placeholder="e.g. employee@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">System Role</label>
            <select
              className="form-control"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              <option value="Employee">Employee</option>
              <option value="IT Admin">IT Admin</option>
              <option value="Auditor">Auditor</option>
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Temporary Password</label>
            <input
              type="password"
              className="form-control"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        </form>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        isOpen={!!resetTarget}
        onClose={() => setResetTarget(null)}
        title={`Reset Password — ${resetTarget?.username}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setResetTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={resetLoading} onClick={handleResetPassword}>
              Reset Password
            </Button>
          </>
        }
      >
        <div className="form-group">
          <label className="form-label">New Password for {resetTarget?.username}</label>
          <input
            type="password"
            className="form-control"
            placeholder="Enter new password"
            value={newResetPassword}
            onChange={(e) => setNewResetPassword(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
}
