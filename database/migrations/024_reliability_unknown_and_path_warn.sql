-- Migration 024: reliability_daily.unknown_seconds, path_warn and path_unknown
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 024: unknown_seconds is the time of a day that health rounds with no known result would have counted (the kiosk row
-- said neither ok, warn nor down, or the round had no database row). That time is never counted as watched or up.
-- path_warn is the number of timed visitor path checks of a day that needed a look (neither ok nor down), so a day
-- with warnings is not shown as "all passed" (backend/features/aiops/reliability.js). path_unknown is the number of
-- checks that were ok but had a step whose result was not known or that was skipped. Days stored before this
-- migration stay NULL until they are worked out again. Each column is added only when it is missing.
SET @has_unknown := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reliability_daily' AND COLUMN_NAME = 'unknown_seconds');
SET @add_unknown := IF(@has_unknown = 0,
    'ALTER TABLE reliability_daily ADD COLUMN unknown_seconds INT UNSIGNED NULL AFTER closed_down_seconds',
    'SELECT 1');
PREPARE add_unknown_statement FROM @add_unknown;
EXECUTE add_unknown_statement;
DEALLOCATE PREPARE add_unknown_statement;

SET @has_path_warn := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reliability_daily' AND COLUMN_NAME = 'path_warn');
SET @add_path_warn := IF(@has_path_warn = 0,
    'ALTER TABLE reliability_daily ADD COLUMN path_warn INT UNSIGNED NULL AFTER path_down',
    'SELECT 1');
PREPARE add_path_warn_statement FROM @add_path_warn;
EXECUTE add_path_warn_statement;
DEALLOCATE PREPARE add_path_warn_statement;

SET @has_path_unknown := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reliability_daily' AND COLUMN_NAME = 'path_unknown');
SET @add_path_unknown := IF(@has_path_unknown = 0,
    'ALTER TABLE reliability_daily ADD COLUMN path_unknown INT UNSIGNED NULL AFTER path_warn',
    'SELECT 1');
PREPARE add_path_unknown_statement FROM @add_path_unknown;
EXECUTE add_path_unknown_statement;
DEALLOCATE PREPARE add_path_unknown_statement;
-- <Jun Kai end>
