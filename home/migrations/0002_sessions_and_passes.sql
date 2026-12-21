-- Backwards compatible: only adds.
--
-- sessions: who is signed in on Home. Only the SHA-256 of the cookie is kept. A member's session names
-- their card's permanent id and the PIN it was opened with; the master's names the PIN version.
CREATE TABLE IF NOT EXISTS sessions (
  id      TEXT PRIMARY KEY,
  role    TEXT NOT NULL CHECK (role IN ('member', 'master')),
  card_id TEXT,
  tag     TEXT,
  pin_ver INTEGER,
  created INTEGER NOT NULL,
  until   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_until ON sessions (until);

-- grants: one per site a session was carried over to. `pass` is the SHA-256 of the single-use pass sent
-- through the browser, `challenge` ties it to the browser that asked, and `ref` is what the site keeps to
-- ask later whether the sign-in still stands.
CREATE TABLE IF NOT EXISTS grants (
  ref        TEXT PRIMARY KEY,
  pass       TEXT NOT NULL UNIQUE,
  session    TEXT NOT NULL,
  site       TEXT NOT NULL,
  challenge  TEXT NOT NULL,
  pass_until INTEGER NOT NULL,
  used       INTEGER
);
CREATE INDEX IF NOT EXISTS grants_session ON grants (session);
