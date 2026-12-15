-- Migration 019: users_email_lookup
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 019: a keyed hash of each visitor email, so a returning visitor is found with one lookup instead of decrypting every
-- stored email on each sign off (backend/features/feedback/emailLookup.js). email_lookup is an HMAC-SHA256 of the
-- lowercased email with a key derived from ENCRYPTION_KEY, so it cannot be reversed without that key; an email that
-- does not decrypt with the key holds 'undecryptable' instead. email_lookup_iv is the start of the email_encrypted value
-- the hash was made from and email_lookup_key the fingerprint of the key it was made with: when email_encrypted is
-- written again or the server has another key, the row counts as not filled, and a lookup never skips such a row.
ALTER TABLE users
  ADD COLUMN email_lookup CHAR(64) NULL,
  ADD COLUMN email_lookup_iv CHAR(32) NULL,
  ADD COLUMN email_lookup_key CHAR(16) NULL,
  ADD INDEX idx_users_email_lookup (email_lookup);
-- <Jun Kai end>
