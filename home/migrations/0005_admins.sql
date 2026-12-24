-- Backwards compatible: only adds.
--
-- admins: member cards that also open what the master login opens. `epoch` is the PIN's epoch when the power was given:
-- after a PIN reset, whoever has the member number chooses the next PIN, so it must be given again.
CREATE TABLE IF NOT EXISTS admins (card_id TEXT PRIMARY KEY, epoch TEXT NOT NULL, added INTEGER NOT NULL);
