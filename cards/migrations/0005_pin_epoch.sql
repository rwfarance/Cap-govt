-- Backwards compatible: only adds. The Workers from before this migration keep working.
--
-- epoch: random, set when a PIN is first chosen and kept when the member changes it. A reset deletes the
-- row, so the PIN chosen next has a new epoch. Other sites (Government Records) tie an official's powers
-- to it, because after a reset whoever has the member number chooses the next PIN.
-- A trigger sets it, so it holds whichever version of the Worker is live.

ALTER TABLE pins ADD COLUMN epoch TEXT;
UPDATE pins SET epoch = lower(hex(randomblob(16))) WHERE epoch IS NULL;
CREATE TRIGGER IF NOT EXISTS pins_epoch AFTER INSERT ON pins WHEN NEW.epoch IS NULL
BEGIN
  UPDATE pins SET epoch = lower(hex(randomblob(16))) WHERE card_id = NEW.card_id;
END;
