-- CAP member cards (cards.capgov.workers.dev)

CREATE TABLE IF NOT EXISTS cards (
  code       TEXT PRIMARY KEY CHECK (length(code) = 13 AND code NOT GLOB '*[^0-9]*'),
  full_name  TEXT NOT NULL CHECK (length(full_name) BETWEEN 1 AND 60),
  rank       TEXT NOT NULL CHECK (rank IN ('founder', 'governor', 'chancellor', 'magistrate', 'bureau-director',
                 'treasurer', 'registrar', 'archivist', 'schoolmaster', 'chartered-member', 'citizen', 'resident')),
  dob        TEXT NOT NULL,                 -- YYYY-MM-DD
  registered TEXT NOT NULL,                 -- YYYY-MM-DD, printed as ISSUED
  renewed    TEXT,                          -- YYYY-MM-DD or NULL; EXPIRES = (renewed or registered) + 6 months
  photo      TEXT,                          -- base64 JPEG (624 x 800), or NULL
  created    INTEGER NOT NULL,              -- unix ms
  updated    INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS cards_name ON cards (full_name COLLATE NOCASE);

-- Settings: pin = 'pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>', pin_ver = integer as text.
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
) STRICT;

-- Failed code / PIN attempts and card creations, per IP address, for rate limits.
CREATE TABLE IF NOT EXISTS fails (ip TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS fails_ip_at ON fails (ip, at);
CREATE INDEX IF NOT EXISTS fails_at ON fails (at);

CREATE TABLE IF NOT EXISTS made (ip TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS made_ip_at ON made (ip, at);
CREATE INDEX IF NOT EXISTS made_at ON made (at);
