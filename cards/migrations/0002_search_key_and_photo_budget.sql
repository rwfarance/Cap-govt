-- Name search that folds accents and case (the Worker computes the key: SQLite's lower() and LIKE
-- only fold ASCII), and the photo size of each public card, for the daily storage budget.

ALTER TABLE cards ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
-- Exact for plain ASCII names. A card saved before this migration with accents in its name is
-- re-keyed the next time it is saved.
UPDATE cards SET name_key = lower(replace(replace(full_name, ' ', ''), '-', ''));

ALTER TABLE made ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
