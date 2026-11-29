-- Persist Team A job status and active lock leases for status sync and cleanup.
USE smart_file_backup_system;

DROP PROCEDURE IF EXISTS _add_team_a_column;
DELIMITER $$
CREATE PROCEDURE _add_team_a_column(IN c VARCHAR(64), IN ddl VARCHAR(500))
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'backup_jobs' AND column_name = c
  ) THEN
    SET @s = CONCAT('ALTER TABLE `backup_jobs` ADD COLUMN `', c, '` ', ddl);
    PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
  END IF;
END$$
DELIMITER ;

CALL _add_team_a_column('team_a_job_state', 'VARCHAR(32) NULL');
CALL _add_team_a_column('team_a_lease_id', 'VARCHAR(255) NULL');
CALL _add_team_a_column('team_a_synced_at', 'DATETIME NULL');

DROP PROCEDURE _add_team_a_column;
