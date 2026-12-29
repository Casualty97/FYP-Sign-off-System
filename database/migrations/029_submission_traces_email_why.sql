-- Migration 029: submission_traces.email_why
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 029: why the email of a sign off did not go out, as one word of a fixed list (backend/features/email/mailWhy.js), for example
-- refused or address. Never a text of the mail server and never an address. NULL means not known, also for every sign off from
-- before this migration. It goes with its row after 30 days. Added only when it is missing.
SET @has_trace_email_why := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'submission_traces' AND COLUMN_NAME = 'email_why');
SET @add_trace_email_why := IF(@has_trace_email_why = 0,
    'ALTER TABLE submission_traces ADD COLUMN email_why VARCHAR(12) NULL',
    'SELECT 1');
PREPARE add_trace_email_why_statement FROM @add_trace_email_why;
EXECUTE add_trace_email_why_statement;
DEALLOCATE PREPARE add_trace_email_why_statement;
-- <Jun Kai end>
