-- Migration 018: maintenance_snapshots + maintenance_checks.step_detail
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 018: what the playback of the live twin could not show before, saved from now on with every health round
-- (backend/features/maintenance/snapshots.js): how many tablets were online, each tablet's name, last heartbeat and
-- battery (no device id, address or browser), whether the kiosk was meant to be open, what closed it and when it opens, which tree
-- the wall screens were set to show and when each wall screen last loaded the leaves. NULL means it could not be read
-- then, never "none". Rows older than 8 days are deleted, the same as maintenance_checks. Times are UTC.
CREATE TABLE IF NOT EXISTS maintenance_snapshots (
  id INT NOT NULL AUTO_INCREMENT,
  taken_at DATETIME(3) NOT NULL,
  tablets_online SMALLINT NULL,
  tablets_known SMALLINT NULL,
  tablets TEXT NULL,
  meant_open TINYINT(1) NULL,
  closed_by VARCHAR(80) NULL,
  opens_at DATETIME(3) NULL,
  display VARCHAR(4) NULL,
  walls TEXT NULL,
  PRIMARY KEY (id),
  KEY idx_maintenance_snapshots_at (taken_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- each step of a visitor path check with its time and its reason (an address in a reason is masked), so a past check
-- can say why a step passed or failed. Added only when it is missing.
SET @has_step_detail := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'maintenance_checks' AND COLUMN_NAME = 'step_detail');
SET @add_step_detail := IF(@has_step_detail = 0,
    'ALTER TABLE maintenance_checks ADD COLUMN step_detail TEXT NULL',
    'SELECT 1');
PREPARE add_step_detail_statement FROM @add_step_detail;
EXECUTE add_step_detail_statement;
DEALLOCATE PREPARE add_step_detail_statement;
-- <Jun Kai end>
