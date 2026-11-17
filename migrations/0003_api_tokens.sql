-- Personal access tokens for the MCP endpoint. Only a SHA-256 digest is stored.
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX api_tokens_owner ON api_tokens(owner, created_at DESC);
