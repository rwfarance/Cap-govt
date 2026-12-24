-- D1 database cap-information.
--
-- staff: the cards that may work here. `desks` lists what each may do, separated by commas: news (post on the front
-- page and run the calendar), distribution (send newsletters), mail (deal with reported conversations). `epoch` is the PIN's epoch when the powers
-- were given: after a PIN reset, whoever has the member number chooses the next PIN, so they must be given again.
CREATE TABLE IF NOT EXISTS staff (
  card_id TEXT PRIMARY KEY,
  epoch   TEXT NOT NULL,
  desks   TEXT NOT NULL DEFAULT '',
  added   INTEGER NOT NULL
);

-- posts: news, which anyone can read, and newsletters, which approved members can read.
CREATE TABLE IF NOT EXISTS posts (
  id      TEXT PRIMARY KEY,
  desk    TEXT NOT NULL CHECK (desk IN ('news', 'distribution')),
  title   TEXT NOT NULL,
  body    TEXT NOT NULL,
  pinned  INTEGER NOT NULL DEFAULT 0,
  by_name TEXT NOT NULL,
  by_card TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER
);
CREATE INDEX IF NOT EXISTS posts_desk ON posts (desk, created);

-- seen: when a member last opened the newsletters, to mark the new ones.
CREATE TABLE IF NOT EXISTS seen (card_id TEXT PRIMARY KEY, at INTEGER NOT NULL);

-- events: the calendar. `day` and `time` are the date and clock time in Arizona. Without `open` only approved members see it.
CREATE TABLE IF NOT EXISTS events (
  id      TEXT PRIMARY KEY,
  kind    TEXT NOT NULL CHECK (kind IN ('meeting', 'vote', 'deadline', 'event')),
  title   TEXT NOT NULL,
  day     TEXT NOT NULL,
  time    TEXT NOT NULL DEFAULT '',
  place   TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  open    INTEGER NOT NULL DEFAULT 0,
  by_card TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_day ON events (day, time);

-- chats: one conversation for each two members. `pair` names both cards with the PIN epoch each had, so after a PIN
-- reset the old conversation can't be opened and a new one starts.
CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, pair TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS parties (
  chat    TEXT NOT NULL REFERENCES chats (id),
  card_id TEXT NOT NULL,
  epoch   TEXT NOT NULL,
  name    TEXT NOT NULL,
  unread  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat, card_id)
);
CREATE INDEX IF NOT EXISTS parties_card ON parties (card_id, epoch);
-- started: new conversations, for the daily limit.
CREATE TABLE IF NOT EXISTS started (card_id TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS started_card ON started (card_id, at);

-- messages and files: `sealed` and `data` are encrypted with the secret MAIL_KEY (src/seal.js). A message's text and the
-- names of its documents are only inside `sealed`.
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats (id), by_card TEXT NOT NULL, sealed BLOB NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat, created);
CREATE INDEX IF NOT EXISTS messages_card ON messages (by_card, created);
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, chat TEXT NOT NULL, message TEXT NOT NULL, by_card TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS files_card ON files (by_card, created);
CREATE TABLE IF NOT EXISTS file_chunks (file TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file, seq));

-- blocks: `card_id` takes no messages from `other`.
CREATE TABLE IF NOT EXISTS blocks (card_id TEXT NOT NULL, other TEXT NOT NULL, PRIMARY KEY (card_id, other));
-- reports: while one is open, officials with the mail desk who aren't in the conversation can read it.
CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats (id), by_card TEXT NOT NULL, reason TEXT NOT NULL, created INTEGER NOT NULL, closed INTEGER);
CREATE INDEX IF NOT EXISTS reports_closed ON reports (closed, created);
