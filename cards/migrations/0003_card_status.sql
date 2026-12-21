-- Every card has a status. A card made on the public page waits for the master's approval;
-- cards the master makes are approved at once. Cards that existed before this are approved.
-- Additive: a Worker from before this migration keeps working (it ignores the column).

ALTER TABLE cards ADD COLUMN status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected'));
CREATE INDEX IF NOT EXISTS cards_status ON cards (status);
