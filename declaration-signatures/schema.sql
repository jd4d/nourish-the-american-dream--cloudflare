-- Signatures for the public "sign the Declaration" wall.
-- Append-only in normal operation; the wall reads rows in id order.

CREATE TABLE IF NOT EXISTS signatures (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  title      TEXT,                -- optional free description ("CEO of n8n", "Future Astronaut")
  name_norm  TEXT    NOT NULL,    -- normalized name, for dedupe (lowercased, accents/leet folded)
  ip_hash    TEXT,                -- salted SHA-256 of the signer IP; for dedupe + rate limiting only
  created_at INTEGER NOT NULL     -- epoch milliseconds
);

-- Wall pages by id (already the primary key).
-- Block the same name being submitted repeatedly from the same device.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sig_norm_ip ON signatures(name_norm, ip_hash);
-- Fast per-IP rate-limit lookups (count recent submissions from one source).
CREATE INDEX IF NOT EXISTS idx_sig_ip_time ON signatures(ip_hash, created_at);
