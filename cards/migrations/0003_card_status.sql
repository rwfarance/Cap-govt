-- Every card has a status. A card made on the public page waits for the master's approval;
-- cards the master makes are approved at once. Cards that existed before this are approved.
--
-- The column defaults to 'pending' (fail closed): a writer that doesn't set it, such as a Worker
-- from before this migration still running during a deploy or after a rollback, can only make
-- cards that wait for approval. The new Worker always sets the status itself.

ALTER TABLE cards ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected'));
UPDATE cards SET status = 'approved';
CREATE INDEX IF NOT EXISTS cards_status ON cards (status);
