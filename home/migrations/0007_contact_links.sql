-- Backwards compatible: only adds.
--
-- contact_links: the two links a member gives out so that others can reach them (README, "Contact links"). `token` is in
-- the mail link and `text_token` in the text link: whoever has only the mail link can't work out the other. New ones end the old links. `epoch` is the PIN's epoch when it was made: after a PIN reset the links stop.
-- `texts`: when the member agreed that people with the text link may see their phone number. NULL means no.
CREATE TABLE IF NOT EXISTS contact_links (
  card_id TEXT PRIMARY KEY,
  epoch   TEXT NOT NULL,
  token   TEXT NOT NULL UNIQUE,
  text_token TEXT NOT NULL UNIQUE,
  texts   INTEGER,
  created INTEGER NOT NULL
);
