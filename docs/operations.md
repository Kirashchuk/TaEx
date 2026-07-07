# Operations runbook

## Service order

**Single-command startup:** `scripts/start-stack.ps1` (or `pnpm stack:start`) brings up Postgres → matcher → relay-indexer → supervised oracle → web with a health check after each stage and a gas pre-flight (`scripts/gas-status.mjs`) before the oracle. PIDs land in `.runtime/stack-pids.json`; `scripts/stop-stack.ps1` shuts everything down. Switches: `-SkipOracle`, `-SkipWeb`, `-Rebuild`, `-ForceOracle`.

The oracle runs under `scripts/oracle-supervisor.mjs`: it restarts the publisher on crashes with backoff, logs every publication to `.runtime/oracle-supervisor.log`, stops permanently (exit 2, no restart) when the publisher balance drops below `ORACLE_MIN_BALANCE_WEI` (default 0.05 USDC), and alerts on a low relay balance to `.runtime/alerts.log`. Gas refill procedure: `docs/runbooks/gas-refill.md`.

Manual order, when starting pieces individually:

1. Start PostgreSQL with `docker compose -f infra/compose.yml up -d postgres`.
   If Docker is unavailable on Windows, run `powershell -File scripts/start-postgres-fallback.ps1`; it creates an isolated cluster on port `55432` and writes an ignored `.runtime/postgres.env`. Stop it with `scripts/stop-postgres-fallback.ps1`.
2. Set all values from `.env.example`; use an encrypted Foundry/ethers keystore and inject passwords from the runtime secret store.
3. Start the matcher. It refuses to start without a 32+ character `RISK_API_TOKEN`.
4. Start relay/indexer. Readiness requires Arc chain ID `5042002` and an indexer cursor.
5. Run `pnpm oracle:supervised` (or `scripts/run-testnet-oracle-live.ps1` for an unsupervised session). The default 30-second staleness limit deliberately halts trading if publishing stops.
6. Start the web app only after matcher `/health` and relay/indexer `/ready` succeed.

## Health and reconciliation

- Matcher: `GET /health`.
- Relay/indexer liveness: `GET /health`; readiness: `GET /ready`.
- Projection audit: `GET /v1/reconcile`. Any mismatch is release-blocking.
- Arc transport: `pnpm arc:check` validates HTTP, WSS, chain ID, USDC code, six-decimal interface, and the Reth client string.
- Monitor journal fsync failures, matcher rejection rates, relay failed/submitted age, indexer lag, oracle age/confidence, insurance reserve, bad debt, and reconciliation mismatches.

## Incident actions

1. Pause settlement with the dedicated pauser account if the oracle, relay, or reconciliation is unsafe.
2. Stop the relay; leave indexer and read APIs running for diagnosis.
3. Preserve the matcher journal and database. Never truncate either during an incident.
4. Rebuild projections through authenticated `POST /v1/admin/rebuild`, then require a clean reconciliation.
5. Resume only after oracle freshness, relay nonce, roles, reserve, cursor, and journal replay are verified.

## Recovery and rollback

- Matcher restart verifies the SHA-256 journal chain and deterministically replays accepted commands.
- Indexer restart verifies the stored block hash; any mismatch triggers a full projection rebuild.
- Contracts are immutable. Rollback means pause old contracts, deploy a new version, publish a new manifest, and explicitly migrate testnet balances/positions under an approved procedure. Never repoint a manifest silently.
- Keep the previous frontend and service images available until the post-deploy lifecycle test passes.

## Market-maker vault (ADR-0005)

- Deploy: `forge script script/DeployMakerVault.s.sol --root contracts` with `PROTOCOL_ADMIN_ADDRESS`, `MM_OPERATOR_ADDRESS`, `COLLATERAL_VAULT_ADDRESS`, `SETTLEMENT_ENGINE_ADDRESS` set. Record the address in the manifest and `MAKER_VAULT_ADDRESS`.
- The operator EOA is the vault's exchange trading account; its keystore follows the relay pattern (`.runtime/keystores/`, ignored). It must hold nothing but vault funds or NAV double-counts.
- Fund flow: LP `deposit` → operator `allocate` (idle → exchange collateral) → bot quotes → operator `recall` (CollateralVault.withdraw back to the vault) → LP `withdraw` (idle only). Use `node apps/market-maker/scripts/vault-ops.mjs status|deposit|withdraw|allocate|recall`.
- Bot: configure `apps/market-maker/.env.example`, run `corepack pnpm --filter @templars/market-maker dev` (or `build` + `start`). Requires matcher, relay-indexer (risk snapshots), and the live oracle — orders are only accepted for ~5 s after each oracle publish.
- The bot cancels its resting quotes on stale oracle (>`MM_ORACLE_STALE_SEC`) and re-derives the ladder from the on-chain oracle price each second; every fill costs the relay ~0.008 USDC in settlement gas, so watch relay balance when quoting tight.
- Restart safety: open orders persist in `MM_ORDERS_FILE` and are cancelled on startup; the matcher has no open-orders endpoint, so never delete this file while orders may be resting.

## Arc full-node fallback

The exchange does not embed Reth. Optionally run the official `circlefin/arc-node` full node and point HTTP/WSS environment variables at it; retain the public endpoint for failover. An Arc full node independently executes and verifies blocks but, under the current permissioned deployment, does not propose or vote.

## Controlled testnet artifacts

- `.runtime/keystores/*.json`, passwords, PostgreSQL data, journals and logs are ignored and must never be committed.
- `apps/relay-indexer/scripts/e2e-arc-testnet.mjs` verifies open/close/withdrawal.
- `apps/relay-indexer/scripts/e2e-risk-arc-testnet.mjs` temporarily lowers test-only margin, tests funding/liquidation, and restores the original config in `finally`.
- `deployments/arc-testnet/manifest.superseded.json` records the abandoned deployment with no user positions; it must never be used by services.
