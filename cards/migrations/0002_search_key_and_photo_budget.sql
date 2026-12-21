-- Not backwards compatible: a Worker from before this migration can't read cards without the photo
-- column. Put the site in maintenance (or deploy the new Worker) at the same time as applying it.
--
-- 1. Photos move to their own table, so a card row is a few hundred bytes: listing, counting and
--    searching cards never walk a photo's overflow pages.
-- 2. A name search key, folded in the Worker (accents, case, spaces, hyphens): SQLite's lower()
--    and LIKE only fold ASCII, so accented names couldn't be found.
-- 3. Per-day totals for public cards (count and photo bytes), checked and bumped in one statement.

CREATE TABLE IF NOT EXISTS photos (
  code  TEXT PRIMARY KEY,                  -- the card's member number (kept in step by the Worker)
  photo TEXT NOT NULL                      -- base64 JPEG, 624 x 800
) STRICT;
INSERT INTO photos (code, photo) SELECT code, photo FROM cards WHERE photo IS NOT NULL;

ALTER TABLE cards ADD COLUMN has_photo INTEGER NOT NULL DEFAULT 0;
UPDATE cards SET has_photo = 1 WHERE photo IS NOT NULL;
ALTER TABLE cards DROP COLUMN photo;

-- '' = not keyed yet. Plain-ASCII names are keyed here exactly as the Worker's searchKey() would;
-- the Worker keys the rest (accented names) the next time the master's list is opened.
ALTER TABLE cards ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
UPDATE cards SET name_key = CASE
  WHEN full_name GLOB '*[^ -~]*' THEN ''
  ELSE coalesce(nullif(lower(replace(replace(full_name, ' ', ''), '-', '')), ''), '-')
END;
CREATE INDEX IF NOT EXISTS cards_unkeyed ON cards (code) WHERE name_key = '';

CREATE TABLE IF NOT EXISTS daily (
  day   TEXT PRIMARY KEY,                  -- YYYY-MM-DD (UTC)
  cards INTEGER NOT NULL,                  -- public cards made that day
  bytes INTEGER NOT NULL                   -- their photos' size (base64 characters)
) STRICT;
