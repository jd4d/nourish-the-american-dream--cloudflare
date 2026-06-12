-- Signatures for the public "sign the Declaration" wall.
-- Append-only in normal operation; the wall reads rows in id order.

CREATE TABLE IF NOT EXISTS signatures (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  title      TEXT,                -- optional free description ("CEO of n8n", "Future Astronaut")
  created_at INTEGER NOT NULL     -- epoch milliseconds
);

-- id is already the primary key (indexed); the wall pages by `WHERE id > ? ORDER BY id`.
