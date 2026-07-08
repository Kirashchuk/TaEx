CREATE TABLE IF NOT EXISTS indexer_cursor (
  chain_id BIGINT PRIMARY KEY,
  block_number BIGINT NOT NULL,
  block_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_events (
  chain_id BIGINT NOT NULL,
  transaction_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_number BIGINT NOT NULL,
  event_name TEXT NOT NULL,
  payload JSONB NOT NULL,
  PRIMARY KEY (chain_id, transaction_hash, log_index)
);

CREATE TABLE IF NOT EXISTS collateral_projection (
  account TEXT PRIMARY KEY,
  balance NUMERIC(78, 0) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS position_projection (
  account TEXT NOT NULL,
  market_id TEXT NOT NULL,
  size NUMERIC(78, 0) NOT NULL,
  entry_price NUMERIC(78, 0) NOT NULL,
  realized_pnl NUMERIC(78, 0) NOT NULL,
  last_funding_payment NUMERIC(78, 0) NOT NULL,
  PRIMARY KEY (account, market_id)
);

CREATE TABLE IF NOT EXISTS fills (
  fill_id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  maker TEXT NOT NULL,
  taker TEXT NOT NULL,
  price NUMERIC(78, 0) NOT NULL,
  quantity NUMERIC(78, 0) NOT NULL,
  maker_fee NUMERIC(78, 0) NOT NULL,
  taker_fee NUMERIC(78, 0) NOT NULL,
  match_sequence NUMERIC(78, 0) NOT NULL,
  transaction_hash TEXT NOT NULL,
  block_number BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS liquidations (
  transaction_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  account TEXT NOT NULL,
  market_id TEXT NOT NULL,
  quantity NUMERIC(78, 0) NOT NULL,
  price NUMERIC(78, 0) NOT NULL,
  deficit NUMERIC(78, 0) NOT NULL,
  PRIMARY KEY (transaction_hash, log_index)
);

CREATE TABLE IF NOT EXISTS relay_transactions (
  fill_id TEXT PRIMARY KEY,
  matcher_fill_key TEXT,
  transaction_hash TEXT,
  status TEXT NOT NULL,
  error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE relay_transactions ADD COLUMN IF NOT EXISTS matcher_fill_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS relay_transactions_matcher_fill_key_idx
  ON relay_transactions(matcher_fill_key) WHERE matcher_fill_key IS NOT NULL;

-- 1-click trading: session-key delegations mirrored from SignerRegistry events.
CREATE TABLE IF NOT EXISTS signer_delegations (
  account TEXT NOT NULL,
  signer TEXT NOT NULL,
  expiry BIGINT NOT NULL,
  PRIMARY KEY (account, signer)
);
