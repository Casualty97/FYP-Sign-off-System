-- Migration 025: audit_receipts
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 025: the ids of the audit entries that came from a file on the PC (backend/core/pendingAudit.js). An id goes in
-- together with its row in audit_logs, so an entry that is sent a second time is not written twice. Ids older than 30
-- days are deleted by the same module.
CREATE TABLE IF NOT EXISTS audit_receipts (
  request_id CHAR(36) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (request_id),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- <Jun Kai end>
