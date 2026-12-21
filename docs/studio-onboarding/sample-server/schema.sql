-- Game-server tables for the KRADAN integration (SQLite or Cloudflare D1). Mirrors MemoryStore in kradan.mjs.
-- Base Sepolia testnet only. No keys, signatures or tokens are stored here.

-- One wallet per character and one character per wallet.
CREATE TABLE IF NOT EXISTS wallets (
  player    TEXT PRIMARY KEY,
  address   TEXT NOT NULL UNIQUE,      -- lowercase 0x address recovered from the signature
  linked_at INTEGER NOT NULL
);

-- Single-use challenges, valid for 10 minutes.
CREATE TABLE IF NOT EXISTS wallet_challenges (
  nonce   TEXT PRIMARY KEY,            -- 32 hex characters
  player  TEXT NOT NULL,
  address TEXT NOT NULL,
  message TEXT NOT NULL,               -- the exact text the wallet signs
  expires INTEGER NOT NULL,
  used    INTEGER NOT NULL DEFAULT 0
);

-- One row per award. The reward ID is stable, so a retry after a timeout reuses it.
CREATE TABLE IF NOT EXISTS kradan_claims (
  reward   TEXT PRIMARY KEY,           -- e.g. mygame-founder-<player id>, at most 80 of [A-Za-z0-9_.-]
  kind     TEXT NOT NULL,
  player   TEXT NOT NULL,
  wallet   TEXT NOT NULL,              -- fixed at the first request; relinking does not move it
  uri      TEXT,
  item_id  TEXT,                       -- on-chain item ID allocated by the Studio (from 1000)
  contract TEXT,
  state    TEXT NOT NULL,              -- requested | draft | pending | issued
  created  INTEGER NOT NULL,
  checked  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS kradan_claims_player ON kradan_claims (player);

-- Short cache of what the linked wallet holds, keyed by wallet so a relink never reuses it.
CREATE TABLE IF NOT EXISTS kradan_holdings (
  player  TEXT PRIMARY KEY,
  wallet  TEXT NOT NULL,
  items   TEXT NOT NULL,               -- JSON array from GET /v1/owners/{wallet}
  fetched INTEGER NOT NULL
);

-- Atomic link (the D1 batch Frontier uses): insert only while the challenge is unused, then consume it.
-- INSERT INTO wallets (address, player, linked_at)
--   SELECT ?1, ?2, ?3 FROM wallet_challenges WHERE nonce = ?4 AND used = 0 AND player = ?2;
-- UPDATE wallet_challenges SET used = 1 WHERE nonce = ?4;
-- If the INSERT changed no rows, the challenge was replayed: answer 409.

-- Local-first claim: INSERT OR IGNORE INTO kradan_claims (...) VALUES (...); then call POST /v1/rewards.
