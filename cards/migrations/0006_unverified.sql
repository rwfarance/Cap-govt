-- Backwards compatible: only adds.
--
-- unverified = 1: made on the public page, and nobody has opened the link or typed the code emailed to its maker.
-- Such a card can't be signed in to. Cards from before this, and cards the master makes, are 0.
ALTER TABLE cards ADD COLUMN unverified INTEGER NOT NULL DEFAULT 0;
