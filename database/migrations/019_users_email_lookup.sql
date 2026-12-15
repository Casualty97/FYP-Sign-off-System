-- Migration 019: users_email_lookup
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 019: a keyed hash of each visitor email, so a returning visitor is found with one indexed lookup instead of
-- decrypting every stored email on each sign off (backend/features/feedback/emailLookup.js). email_lookup is an
-- HMAC-SHA256 of the lowercased email with a key derived from ENCRYPTION_KEY, so it cannot be reversed without that key.
-- email_lookup_iv is the start (the random IV) of the email_encrypted value the hash was made from: when email_encrypted
-- is written again (a new email, a new key, a cleared email), the IV no longer matches and the row is treated as not
-- filled yet. Rows are filled by the server in small batches; an empty row is never skipped by a lookup.
ALTER TABLE users
  ADD COLUMN email_lookup CHAR(64) NULL,
  ADD COLUMN email_lookup_iv CHAR(32) NULL,
  ADD INDEX idx_users_email_lookup (email_lookup);
-- <Jun Kai end>
