-- Migration 028: submission_traces.visit
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 028: which tries belong to one sign off (backend/features/trace/visitNumbers.js). A visitor whose save failed taps Submit
-- again, and every tap is a row of its own. All of them get the same number here until one is saved: the start time of the
-- server and a counter, for example mjq1x2ab-17. It says nothing about the visitor. A question mark at its end: it can be
-- the same visitor as an earlier number, and mjq1x2ab-17=12? names it. The longest one has 44 characters: 9 for the time, 16 for
-- each counter and 3 signs. Rows saved before this migration stay NULL, and NULL means not known.
-- The key is for the deletion of a sign off, which takes the number off all its rows. Added only when it is missing.
SET @has_trace_visit := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'submission_traces' AND COLUMN_NAME = 'visit');
SET @add_trace_visit := IF(@has_trace_visit = 0,
    'ALTER TABLE submission_traces ADD COLUMN visit VARCHAR(48) NULL, ADD KEY idx_submission_traces_visit (visit)',
    'SELECT 1');
PREPARE add_trace_visit_statement FROM @add_trace_visit;
EXECUTE add_trace_visit_statement;
DEALLOCATE PREPARE add_trace_visit_statement;
-- <Jun Kai end>
