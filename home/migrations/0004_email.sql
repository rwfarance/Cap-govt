-- Backwards compatible: only adds. A Worker from before this migration keeps working.
--
-- contacts: whether the member has confirmed the email. `token` is the SHA-256 of the one in the emailed link.
-- `signin` = 1 when that link signs the member in (a new account); then `code` is the SHA-256 of the 6-digit code in
-- the same email, and `tries` counts the codes typed.
-- emails_sent: who was emailed in the last day, for the limits. The emails themselves are never stored.
ALTER TABLE contacts ADD COLUMN confirmed INTEGER;
ALTER TABLE contacts ADD COLUMN token TEXT;
ALTER TABLE contacts ADD COLUMN token_until INTEGER;
ALTER TABLE contacts ADD COLUMN signin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts ADD COLUMN code TEXT;
ALTER TABLE contacts ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS contacts_token ON contacts (token);

CREATE TABLE IF NOT EXISTS emails_sent (
  id      TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  email   TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS emails_sent_created ON emails_sent (created);
