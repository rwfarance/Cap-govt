-- Backwards compatible: only adds. A Worker from before this migration keeps working.
--
-- 1. card_id: a permanent random id. Member numbers can be changed, and reused once a card is deleted,
--    so PINs and links to other sites hang on this id, never on the number. NULL = made by an older
--    Worker; the Worker fills it in the next time that card signs in.
-- 2. pins: each member's own PIN. No row = not chosen yet, or reset by the master. `tag` is random and
--    changes with the PIN, which ends every session signed in with the old one.
-- 3. pin_fails: wrong PINs per card, so guessing from many addresses doesn't help.

ALTER TABLE cards ADD COLUMN card_id TEXT;
UPDATE cards SET card_id = lower(hex(randomblob(16))) WHERE card_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cards_card_id ON cards (card_id);

CREATE TABLE IF NOT EXISTS pins (
  card_id TEXT PRIMARY KEY,
  hash    TEXT NOT NULL,                   -- pbkdf2-sha256$<iterations>$<salt>$<hash>
  tag     TEXT NOT NULL,
  updated INTEGER NOT NULL                 -- unix ms
) STRICT;

CREATE TABLE IF NOT EXISTS pin_fails (card_id TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS pin_fails_card_at ON pin_fails (card_id, at);
CREATE INDEX IF NOT EXISTS pin_fails_at ON pin_fails (at);
