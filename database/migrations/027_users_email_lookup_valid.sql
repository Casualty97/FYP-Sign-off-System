-- Migration 027: users_email_lookup_valid
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 027: an index that finds the visitors of one email. Migration 019 added the keyed hash of the email, but whether a hash
-- still counts was worked out for each visitor at each search, so every search read the whole table, and a sign off searches
-- twice (about 2.4 ms longer for each 1,000 sign offs). email_lookup_valid now holds the answer: the fingerprint of the key
-- when the hash was made from the email that stands in the row, a fixed text when the row has no email, and NULL when the
-- hash has to be made (again). MySQL works it out itself whenever the row changes, whoever changes it.
-- No personal data in a new place: the column holds nothing that was made from the email. The hash stands in one index, as
-- before, because the index of 019, which no search could use, goes. The column is VIRTUAL, so the table is not written
-- again, and INVISIBLE, so a SELECT * gives the same columns as before.
-- Only what is missing is done, all in one step: nobody can write a visitor between the column and its index.
SET @parts := CONCAT_WS(', ',
    IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'email_lookup_valid') = 0,
        'ADD COLUMN email_lookup_valid CHAR(20) GENERATED ALWAYS AS (CASE
            WHEN email_encrypted IS NULL THEN ''no email, no hash''
            WHEN email_lookup IS NOT NULL AND email_lookup_iv = LEFT(email_encrypted, 32) THEN email_lookup_key
            ELSE NULL END) VIRTUAL INVISIBLE', NULL),
    IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'idx_users_email_lookup_valid') = 0,
        'ADD INDEX idx_users_email_lookup_valid (email_lookup_valid, email_lookup)', NULL),
    IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'idx_users_email_lookup') > 0,
        'DROP INDEX idx_users_email_lookup', NULL));
SET @statement := IF(@parts = '', 'SELECT 1', CONCAT('ALTER TABLE users ', @parts));
PREPARE users_email_lookup_valid FROM @statement;
EXECUTE users_email_lookup_valid;
DEALLOCATE PREPARE users_email_lookup_valid;
-- <Jun Kai end>
