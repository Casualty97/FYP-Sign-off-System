-- Migration 026: feedback_photo_indexes
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 026: an index on each of the two photo columns of feedback. A sign off that names a photo asks whether an older sign
-- off already uses that photo (backend/features/feedback/photoOwner.js), and without an index the question reads every row
-- of the table. With both, MySQL can look the name up in each index and put the two results together (index merge).
-- Each index is added only when it is missing.
SET @has_photo_index := (SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'feedback' AND INDEX_NAME = 'idx_photo_path');
SET @add_photo_index := IF(@has_photo_index = 0,
    'ALTER TABLE feedback ADD INDEX idx_photo_path (photo_path)',
    'SELECT 1');
PREPARE add_photo_index_statement FROM @add_photo_index;
EXECUTE add_photo_index_statement;
DEALLOCATE PREPARE add_photo_index_statement;

SET @has_processed_index := (SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'feedback' AND INDEX_NAME = 'idx_processed_photo_path');
SET @add_processed_index := IF(@has_processed_index = 0,
    'ALTER TABLE feedback ADD INDEX idx_processed_photo_path (processed_photo_path)',
    'SELECT 1');
PREPARE add_processed_index_statement FROM @add_processed_index;
EXECUTE add_processed_index_statement;
DEALLOCATE PREPARE add_processed_index_statement;
-- <Jun Kai end>
