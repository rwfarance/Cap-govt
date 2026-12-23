-- Backwards compatible: only adds. A Worker from before this migration keeps working.
--
-- contacts: whether the member has confirmed the email. `token` is the SHA-256 of the one in the link.
-- outbox: emails waiting to be sent from the Cap Government Gmail. Nothing in this Worker sends them: a scheduled
-- task outside Cloudflare does (home/README.md, "Emails"). `body` can hold a starter PIN, so it is blanked once sent.
ALTER TABLE contacts ADD COLUMN confirmed INTEGER;
ALTER TABLE contacts ADD COLUMN token TEXT;
ALTER TABLE contacts ADD COLUMN token_until INTEGER;
CREATE INDEX IF NOT EXISTS contacts_token ON contacts (token);

CREATE TABLE IF NOT EXISTS outbox (
  id      TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  email   TEXT NOT NULL,
  subject TEXT NOT NULL,
  body    TEXT NOT NULL,
  created INTEGER NOT NULL,
  claimed INTEGER,
  sent    INTEGER
);
CREATE INDEX IF NOT EXISTS outbox_created ON outbox (created);
CREATE INDEX IF NOT EXISTS outbox_card ON outbox (card_id);
