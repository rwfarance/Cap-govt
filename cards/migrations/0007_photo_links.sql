-- Backwards compatible: only adds. (0006 belongs to the email confirmation work.)
--
-- Links in the daily "add your photo" email. Each opens its member's card on the photo upload until it
-- expires. Only the SHA-256 (hex) of the link's token is kept. `epoch` is the PIN's epoch (0005) when the
-- link was made, so a PIN reset ends the links sent before it. The sender adds the rows (README, "Photo reminders").
CREATE TABLE IF NOT EXISTS photo_links (
  hash    TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  epoch   TEXT NOT NULL,
  until   INTEGER NOT NULL                 -- unix ms
) STRICT;
CREATE INDEX IF NOT EXISTS photo_links_until ON photo_links (until);
