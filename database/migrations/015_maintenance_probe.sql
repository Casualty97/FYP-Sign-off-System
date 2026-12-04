-- Migration 015: maintenance_probe
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 015: the visitor path check of the Maintenance page (backend/features/maintenance/probes.js) writes one random token
-- here, reads it back and deletes it, so it tests a real database write without touching any feedback table. The
-- table is empty between checks; a row left by a check that stopped halfway is deleted by the next check after an
-- hour. Times are UTC.
CREATE TABLE IF NOT EXISTS maintenance_probe (
  id INT NOT NULL AUTO_INCREMENT,
  token CHAR(32) NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_maintenance_probe_token (token),
  KEY idx_maintenance_probe_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- <Jun Kai end>
