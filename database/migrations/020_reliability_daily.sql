-- Migration 020: reliability_daily + reliability_episodes
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 020: the reliability numbers of each UTC day (backend/features/aiops/reliability.js): uptime, time to detect and time
-- to recover, worked out from the health results, the visitor path checks and the incidents by one set of rules
-- (rules_version), so days from before and after a fix are measured the same way. The source tables are pruned after
-- 8, 30 and 90 days; these rows are kept for good. NULL means the source was not there for the whole day, never zero.
CREATE TABLE IF NOT EXISTS reliability_daily (
  day DATE NOT NULL,
  rules_version SMALLINT UNSIGNED NOT NULL,
  health_rounds INT UNSIGNED NULL,
  watched_seconds INT UNSIGNED NULL,
  down_seconds INT UNSIGNED NULL,
  uptime_pct DECIMAL(6,3) NULL,
  path_checks INT UNSIGNED NULL,
  path_down INT UNSIGNED NULL,
  path_uptime_pct DECIMAL(6,3) NULL,
  faults_opened INT UNSIGNED NULL,
  warnings_opened INT UNSIGNED NULL,
  detect_n INT UNSIGNED NULL,
  detect_sum_seconds INT UNSIGNED NULL,
  detect_max_seconds INT UNSIGNED NULL,
  recover_n INT UNSIGNED NULL,
  recover_sum_seconds INT UNSIGNED NULL,
  recover_max_seconds INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- one row per episode of an incident (from its opened or reopened event to the next resolved event), so the medians
-- of any date range can still be worked out after the incidents themselves are pruned. Times are UTC.
CREATE TABLE IF NOT EXISTS reliability_episodes (
  event_id BIGINT NOT NULL,
  incident_id INT NOT NULL,
  day DATE NOT NULL,
  rules_version SMALLINT UNSIGNED NOT NULL,
  detector VARCHAR(30) NOT NULL,
  kind VARCHAR(40) NOT NULL,
  severity VARCHAR(10) NOT NULL,
  fault TINYINT(1) NOT NULL,
  past TINYINT(1) NOT NULL,
  false_alarm TINYINT(1) NOT NULL,
  started_at DATETIME(3) NULL,
  opened_at DATETIME(3) NOT NULL,
  resolved_at DATETIME(3) NULL,
  detect_seconds INT UNSIGNED NULL,
  recover_seconds INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (event_id),
  KEY idx_reliability_episodes_day (day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- <Jun Kai end>
