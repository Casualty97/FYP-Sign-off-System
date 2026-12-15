-- Migration 022: maintenance_snapshots.alarms
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 022: whether a failed visitor path check could open an incident at the time of each snapshot (runner.js alarms():
-- 'on', 'detection-off' or 'detector-off'), so the playback of the live twin says what the live page said then.
-- Rows saved before this migration stay NULL, and the playback says that the alarm state was not saved then.
-- Added only when it is missing.
SET @has_snapshot_alarms := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'maintenance_snapshots' AND COLUMN_NAME = 'alarms');
SET @add_snapshot_alarms := IF(@has_snapshot_alarms = 0,
    'ALTER TABLE maintenance_snapshots ADD COLUMN alarms VARCHAR(16) NULL',
    'SELECT 1');
PREPARE add_snapshot_alarms_statement FROM @add_snapshot_alarms;
EXECUTE add_snapshot_alarms_statement;
DEALLOCATE PREPARE add_snapshot_alarms_statement;
-- <Jun Kai end>
