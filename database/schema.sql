-- ============================================================================
-- Smart File Backup System - Team C (DBMS) complete schema + demo seed data
-- ----------------------------------------------------------------------------
-- The team-supplied archive only contained "additive" migrations (004-006) and
-- no base schema, so this file rebuilds the base tables from the queries that
-- team-c-database/server.js actually runs, and already includes everything the
-- migrations 003/004/005/006 add. It is SAFE TO RE-RUN (IF NOT EXISTS / INSERT
-- IGNORE) and never drops data.
--
-- Normally you do not run this by hand: `npm run setup` imports it for you.
-- ============================================================================

CREATE DATABASE IF NOT EXISTS smart_file_backup_system2
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE smart_file_backup_system;

-- ---------------------------------------------------------------- reference
CREATE TABLE IF NOT EXISTS roles (
  role_id    INT          NOT NULL AUTO_INCREMENT,
  role_name  VARCHAR(50)  NOT NULL,
  PRIMARY KEY (role_id),
  UNIQUE KEY uq_roles_name (role_name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS retention_policies (
  policy_id      INT          NOT NULL AUTO_INCREMENT,
  policy_name    VARCHAR(100) NOT NULL,
  duration_days  INT          NOT NULL,
  PRIMARY KEY (policy_id),
  UNIQUE KEY uq_policy_name (policy_name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS storage_locations (
  location_id  INT           NOT NULL AUTO_INCREMENT,
  path         VARCHAR(500)  NOT NULL,
  capacity_gb  INT           NOT NULL DEFAULT 100,
  PRIMARY KEY (location_id),
  UNIQUE KEY uq_location_path (path)
) ENGINE=InnoDB;

-- -------------------------------------------------------------------- users
CREATE TABLE IF NOT EXISTS users (
  user_id        INT           NOT NULL AUTO_INCREMENT,
  username       VARCHAR(50)   NOT NULL,
  role_id        INT           NOT NULL,
  name           VARCHAR(100)  NOT NULL,
  email          VARCHAR(150)  NOT NULL,
  password_hash  VARCHAR(255)  NOT NULL,
  is_active      TINYINT(1)    NOT NULL DEFAULT 1,
  created_at     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_email (email),
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles (role_id)
) ENGINE=InnoDB;

-- -------------------------------------------------------------- files/versions
CREATE TABLE IF NOT EXISTS files (
  file_id                 INT           NOT NULL AUTO_INCREMENT,
  user_id                 INT           NOT NULL,
  location_id             INT           NULL,
  policy_id               INT           NULL,
  file_name               VARCHAR(255)  NOT NULL,
  source_path             VARCHAR(500)  NOT NULL,           -- object key in MinIO
  upload_idempotency_key  VARCHAR(100)  NULL,
  created_at              TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (file_id),
  UNIQUE KEY uq_files_owner_upload_key (user_id, upload_idempotency_key),
  KEY idx_files_user (user_id),
  CONSTRAINT fk_files_user     FOREIGN KEY (user_id)     REFERENCES users (user_id),
  CONSTRAINT fk_files_location FOREIGN KEY (location_id) REFERENCES storage_locations (location_id),
  CONSTRAINT fk_files_policy   FOREIGN KEY (policy_id)   REFERENCES retention_policies (policy_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS file_versions (
  version_id      INT           NOT NULL AUTO_INCREMENT,
  file_id         INT           NOT NULL,
  version_number  INT           NOT NULL,
  checksum        VARCHAR(128)  NOT NULL,                   -- SHA-256 hex
  size_bytes      BIGINT        NOT NULL DEFAULT 0,
  state           VARCHAR(32)   NOT NULL DEFAULT 'COMMITTED',
  object_key      VARCHAR(500)  NULL,
  created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (version_id),
  UNIQUE KEY uq_version_per_file (file_id, version_number),
  CONSTRAINT fk_versions_file FOREIGN KEY (file_id) REFERENCES files (file_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chunks (
  chunk_id     INT           NOT NULL AUTO_INCREMENT,
  chunk_hash   VARCHAR(128)  NOT NULL,
  chunk_size   INT           NOT NULL,
  storage_ref  VARCHAR(500)  NULL,
  PRIMARY KEY (chunk_id),
  UNIQUE KEY uq_chunk_hash (chunk_hash)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS version_chunks (
  version_id   INT NOT NULL,
  sequence_no  INT NOT NULL,
  chunk_id     INT NOT NULL,
  PRIMARY KEY (version_id, sequence_no),
  KEY idx_vc_chunk (chunk_id),
  CONSTRAINT fk_vc_version FOREIGN KEY (version_id) REFERENCES file_versions (version_id) ON DELETE CASCADE,
  CONSTRAINT fk_vc_chunk   FOREIGN KEY (chunk_id)   REFERENCES chunks (chunk_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------- backup / restore
CREATE TABLE IF NOT EXISTS backup_jobs (
  backup_id                   INT           NOT NULL AUTO_INCREMENT,
  user_id                     INT           NOT NULL,
  file_id                     INT           NOT NULL,
  version_id                  INT           NOT NULL,
  backup_type                 VARCHAR(32)   NOT NULL,
  idempotency_key             VARCHAR(100)  NOT NULL,
  state                       VARCHAR(32)   NOT NULL DEFAULT 'REQUESTED',
  correlation_id              VARCHAR(100)  NULL,
  created_at                  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  committed_at                DATETIME      NULL,
  backup_object_key           VARCHAR(500)  NULL,
  failure_reason              TEXT          NULL,
  -- Team B manifest tracking (migration 005)
  team_b_manifest_status      VARCHAR(24)   NOT NULL DEFAULT 'NOT_REQUESTED',
  team_b_manifest_started_at  DATETIME      NULL,
  team_b_dedup_result_id      VARCHAR(255)  NULL,
  team_b_merkle_root          VARCHAR(255)  NULL,
  team_b_source_provider      VARCHAR(32)   NULL,
  team_b_source_bucket        VARCHAR(255)  NULL,
  team_b_source_key           VARCHAR(500)  NULL,
  team_b_manifest_error       TEXT          NULL,
  -- Team A job tracking (migration 006)
  team_a_job_state            VARCHAR(32)   NULL,
  team_a_lease_id             VARCHAR(255)  NULL,
  team_a_synced_at            DATETIME      NULL,
  PRIMARY KEY (backup_id),
  UNIQUE KEY uq_backup_idempotency (idempotency_key),
  KEY idx_backup_user (user_id),
  KEY idx_backup_state (state),
  CONSTRAINT fk_backup_user    FOREIGN KEY (user_id)    REFERENCES users (user_id),
  CONSTRAINT fk_backup_file    FOREIGN KEY (file_id)    REFERENCES files (file_id),
  CONSTRAINT fk_backup_version FOREIGN KEY (version_id) REFERENCES file_versions (version_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS restore_requests (
  restore_id           INT           NOT NULL AUTO_INCREMENT,
  backup_id            INT           NOT NULL,
  version_id           INT           NOT NULL,
  user_id              INT           NOT NULL,
  commit_status        VARCHAR(32)   NOT NULL DEFAULT 'PENDING',
  correlation_id       VARCHAR(100)  NULL,
  requested_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at         DATETIME      NULL,
  restored_object_key  VARCHAR(500)  NULL,
  error_message        TEXT          NULL,
  PRIMARY KEY (restore_id),
  KEY idx_restore_user (user_id),
  CONSTRAINT fk_restore_backup  FOREIGN KEY (backup_id)  REFERENCES backup_jobs (backup_id),
  CONSTRAINT fk_restore_version FOREIGN KEY (version_id) REFERENCES file_versions (version_id),
  CONSTRAINT fk_restore_user    FOREIGN KEY (user_id)    REFERENCES users (user_id)
) ENGINE=InnoDB;

-- -------------------------------------------------------------- audit / outbox
CREATE TABLE IF NOT EXISTS audit_log (
  audit_id        BIGINT        NOT NULL AUTO_INCREMENT,
  actor_id        INT           NULL,
  action          VARCHAR(100)  NOT NULL,
  entity_type     VARCHAR(50)   NOT NULL,
  entity_id       INT           NULL,
  correlation_id  VARCHAR(100)  NULL,
  created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (audit_id),
  KEY idx_audit_entity (entity_type, entity_id),
  KEY idx_audit_corr (correlation_id),
  KEY idx_audit_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS outbox_events (
  event_id        BIGINT        NOT NULL AUTO_INCREMENT,
  event_type      VARCHAR(100)  NOT NULL,
  aggregate_type  VARCHAR(50)   NOT NULL,
  aggregate_id    INT           NOT NULL,
  correlation_id  VARCHAR(100)  NOT NULL,
  payload         JSON          NOT NULL,
  status          VARCHAR(20)   NOT NULL DEFAULT 'PENDING',
  created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_at    TIMESTAMP     NULL DEFAULT NULL,
  PRIMARY KEY (event_id),
  KEY idx_outbox_status_created (status, created_at),
  KEY idx_outbox_correlation_id (correlation_id)
) ENGINE=InnoDB;

-- ============================================================================
-- DEMO SEED DATA  (demo password for every account below:  Password@123)
-- ============================================================================
INSERT IGNORE INTO roles (role_id, role_name) VALUES
  (1, 'Employee'), (2, 'IT Admin'), (3, 'Auditor');

INSERT IGNORE INTO retention_policies (policy_id, policy_name, duration_days) VALUES
  (1, 'Standard 90 days', 90),
  (2, 'Long-term 1 year', 365),
  (3, 'Short-term 30 days', 30);

INSERT IGNORE INTO storage_locations (location_id, path, capacity_gb) VALUES
  (1, 'minio://smart-file-backups', 100);

-- bcrypt hash of "Password@123"
INSERT IGNORE INTO users (user_id, username, role_id, name, email, password_hash, is_active) VALUES
  (1, 'admin1',    2, 'Asha IT Admin',     'admin1@example.com',    '$2a$10$Eu68fU0SsO5mOaUtjUojyuxwe7nHvChn6s/95ZMDyjEONhv8zQzVq', 1),
  (2, 'employee1', 1, 'Ravi Employee',     'employee1@example.com', '$2a$10$Eu68fU0SsO5mOaUtjUojyuxwe7nHvChn6s/95ZMDyjEONhv8zQzVq', 1),
  (3, 'employee2', 1, 'Meera Employee',    'employee2@example.com', '$2a$10$Eu68fU0SsO5mOaUtjUojyuxwe7nHvChn6s/95ZMDyjEONhv8zQzVq', 1),
  (4, 'auditor1',  3, 'Karan Auditor',     'auditor1@example.com',  '$2a$10$Eu68fU0SsO5mOaUtjUojyuxwe7nHvChn6s/95ZMDyjEONhv8zQzVq', 1);
