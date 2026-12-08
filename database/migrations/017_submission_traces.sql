-- Migration 017: submission_traces
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 017: one row per feedback submission the kiosk handled (backend/features/trace/submissionTrace.js), with how long each
-- step took: line_ms from arriving to leaving the line of saves, gate_ms waiting at the save gate for an archive delete
-- step, save_ms for the daily limit check and the save, reply_ms for the reply to go out. waited_behind counts the
-- submissions saved while this one waited in line. outcome is saved, daily_limit, error or client_gone (the tablet left
-- before the reply; feedback_id still shows whether the save went through). source is the device type the tablet sends
-- (mobile or desktop). email_state is sent or failed, email_ms how long the thank you email took. No names, emails or
-- answers are kept.
-- wall2d_at and wall3d_at are written by the wall PC's own server (backend/features/trace/wallWatch.js) when a 2D or 3D
-- wall screen first loads the leaf. Rows older than 30 days are deleted. Times are UTC.
CREATE TABLE IF NOT EXISTS submission_traces (
  id INT NOT NULL AUTO_INCREMENT,
  feedback_id INT NULL,
  server VARCHAR(8) NULL,
  source VARCHAR(16) NULL,
  received_at DATETIME(3) NULL,
  line_ms INT NULL,
  gate_ms INT NULL,
  save_ms INT NULL,
  reply_ms INT NULL,
  committed_at DATETIME(3) NULL,
  outcome VARCHAR(16) NULL,
  waited_behind INT NULL,
  email_state VARCHAR(8) NULL,
  email_ms INT NULL,
  wall2d_at DATETIME(3) NULL,
  wall3d_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_submission_traces_feedback (feedback_id),
  KEY idx_submission_traces_received (received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per kind of wall screen ('2d' or '3d'): watching_since is when the wall PC's server started watching that kind
-- (leaves shown before it have no wall time), last_load_at the last time such a screen loaded the leaves.
CREATE TABLE IF NOT EXISTS twin_wall_screens (
  kind VARCHAR(4) NOT NULL,
  watching_since DATETIME(3) NOT NULL,
  last_load_at DATETIME(3) NOT NULL,
  PRIMARY KEY (kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- <Jun Kai end>
