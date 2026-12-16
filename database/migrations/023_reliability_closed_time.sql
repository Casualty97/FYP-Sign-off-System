-- Migration 023: reliability_daily.closed_watched_seconds and closed_down_seconds
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 023: the part of a day's watched and down time when the kiosk was meant to be closed, from the opening state saved
-- with each health round (maintenance_snapshots.meant_open), so the API can show uptime over the opening hours on
-- its own (backend/features/aiops/reliability.js, rules version 2). NULL when the opening state of any watched part
-- of the day is not known. Days stored before this migration stay NULL until they are worked out again.
-- Each column is added only when it is missing.
SET @has_closed_watched := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reliability_daily' AND COLUMN_NAME = 'closed_watched_seconds');
SET @add_closed_watched := IF(@has_closed_watched = 0,
    'ALTER TABLE reliability_daily ADD COLUMN closed_watched_seconds INT UNSIGNED NULL AFTER uptime_pct',
    'SELECT 1');
PREPARE add_closed_watched_statement FROM @add_closed_watched;
EXECUTE add_closed_watched_statement;
DEALLOCATE PREPARE add_closed_watched_statement;

SET @has_closed_down := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reliability_daily' AND COLUMN_NAME = 'closed_down_seconds');
SET @add_closed_down := IF(@has_closed_down = 0,
    'ALTER TABLE reliability_daily ADD COLUMN closed_down_seconds INT UNSIGNED NULL AFTER closed_watched_seconds',
    'SELECT 1');
PREPARE add_closed_down_statement FROM @add_closed_down;
EXECUTE add_closed_down_statement;
DEALLOCATE PREPARE add_closed_down_statement;
-- <Jun Kai end>
