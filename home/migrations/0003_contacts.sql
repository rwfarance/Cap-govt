-- Backwards compatible: only adds.
--
-- contacts: what members wrote on Home's Information tab. Only the member can read their own row.
-- `epoch` is the PIN's epoch (cards/migrations/0005) when it was saved. After a PIN reset, whoever has the
-- member number chooses the next PIN, so details saved before the reset are never shown again.
CREATE TABLE IF NOT EXISTS contacts (
  card_id TEXT PRIMARY KEY,
  epoch   TEXT NOT NULL,
  email   TEXT NOT NULL DEFAULT '',
  phone   TEXT NOT NULL DEFAULT '',
  other   TEXT NOT NULL DEFAULT '',
  updated INTEGER NOT NULL
);
