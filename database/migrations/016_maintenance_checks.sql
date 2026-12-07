-- Migration 016: maintenance_checks
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 016: one row per visitor path check (backend/features/maintenance/checksLog.js), so the Maintenance page can count
-- the checks that passed this week and draw the past 7 days. The page only needs 7 days, so rows older than 8 days
-- are deleted. steps holds each step and its result, for example "start:ok,db:ok,questions:ok,mail:warn". Times are UTC.
CREATE TABLE IF NOT EXISTS maintenance_checks (
  id INT NOT NULL AUTO_INCREMENT,
  checked_at DATETIME NOT NULL,
  state VARCHAR(10) NOT NULL,
  run_trigger VARCHAR(10) NOT NULL,
  steps VARCHAR(255) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_maintenance_checks_at (checked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- <Jun Kai end>
