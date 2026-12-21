-- D1 database cap-home, as deployed.
CREATE TABLE IF NOT EXISTS links (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  url     TEXT NOT NULL,
  blurb   TEXT NOT NULL DEFAULT '',
  pos     INTEGER NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS fails (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fails_ip_at ON fails (ip, at);
CREATE INDEX IF NOT EXISTS fails_at ON fails (at);
