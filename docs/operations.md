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

## Monitoring and alerts

- `scripts/metrics-alerter.mjs` (started by `start-stack.ps1`) polls the relay/indexer `/metrics` every `METRICS_POLL_SECONDS` and appends an alert to `.runtime/alerts.log` when `templars_relay_enabled` drops to 0, `templars_indexer_lag_blocks` exceeds `INDEXER_LAG_ALERT_BLOCKS` (default 50), or `templars_relay_failed_total` rises. Recovery is logged so the file is not spammed.
- The oracle supervisor and keeper write to the same `.runtime/alerts.log` (low gas, stale reserve, reconcile mismatches). Tail that one file to see every operational alert.

## Journal backup and restore

- The matcher journal (`.runtime/matcher-final.jsonl`) is the matcher's source of truth: on restart it verifies the SHA-256 hash chain and replays accepted commands to rebuild the book. Positions and collateral are on-chain and independent of the journal; only resting orders live solely in it.
- Back up with `pnpm journal:backup` (or `scripts/backup-journal.ps1 -Prune 20`): writes a timestamped copy plus a `.sha256` under `.runtime/journal-backups/`. Schedule it (Task Scheduler / cron) for periodic snapshots.
- **Restore procedure**: stop the matcher (`scripts/stop-stack.ps1`), verify the backup (`Get-FileHash` against its `.sha256`), copy it over `.runtime/matcher-final.jsonl`, then start the stack. The matcher re-verifies the chain and replays on boot; a corrupt/truncated journal fails fast at startup rather than serving a bad book. Verified: backup + checksum match on 2026-07-08.
- On an engine redeploy (EIP-712 domain change) the old journal's signatures no longer match the new domain — archive it (`matcher-final.pre-*.jsonl`) and start fresh instead of replaying across the cut-over.

## Recovery and rollback

- Matcher restart verifies the SHA-256 journal chain and deterministically replays accepted commands.
- Indexer restart verifies the stored block hash; any mismatch triggers a full projection rebuild.
- Contracts are immutable. Rollback means pause old contracts, deploy a new version, publish a new manifest, and explicitly migrate testnet balances/positions under an approved procedure. Never repoint a manifest silently.
- Keep the previous frontend and service images available until the post-deploy lifecycle test passes.

## Keeper services (funding + liquidations)

- The keeper runs as `apps/relay-indexer/scripts/keeper.mjs` (`pnpm keeper`); `scripts/start-stack.ps1` starts it automatically when `.runtime/keeper.env` exists (`-SkipKeeper` to opt out).
- **Dedicated wallet**: create with `node apps/relay-indexer/scripts/create-keeper-wallet.mjs`, then grant `KEEPER_ROLE` and fund gas with `node apps/relay-indexer/scripts/setup-keeper.mjs` (stop the oracle first — it shares the deployer nonce). A separate key keeps keeper gas spend accountable (`scripts/gas-status.mjs` tracks it with its own thresholds: warn 0.02 / stop 0.005 USDC) and cannot race the oracle publisher's nonce.
- **Funding**: every `FUNDING_INTERVAL_SECONDS` (default 1 h) the keeper pushes `updateFunding` with an index delta of `clamp(avg premium, ±maxFundingRate) × markPrice`, where the premium is the matcher book mid vs oracle price sampled once a minute. Sub-cent deltas and stale-oracle windows are skipped (no gas spent). Positions pay lazily on their next touch.
- **Liquidations**: every `LIQUIDATION_INTERVAL_SECONDS` (default 20 s) the keeper scans relay `GET /v1/accounts`, reads `engine.accountState()` for accounts with open positions, and calls `liquidate(account, market, |size|)` when equity < maintenance margin. Skipped while the oracle is stale — `liquidate` would revert `OracleInvalid`.
- **Telemetry**: every `TELEMETRY_INTERVAL_SECONDS` (default 5 min) the keeper logs its gas balance, the insurance fund reserve, and open notional to `.runtime/keeper.log`; alerts land in `.runtime/alerts.log` when keeper gas runs low or the reserve drops below 1% of open notional.
- **Bad-debt coverage**: the insurance fund reserve is symbolic on this testnet (~0.04 USDC from fees). A single deep-underwater liquidation can exceed it; the deficit is recorded on-chain (`InsuranceDeficitRecorded`) and indexed into the `liquidations` table. Top up with `InsuranceFund.seed(amount)` from any funded account if a drill needs real coverage.

## Market-maker vault (ADR-0005 v2, self-custody)

Live: MakerVault `0x0136253CA34aC94b1C3878836A2432656f995082` (manifest `contracts.makerVault`). The **vault contract is itself the exchange trading account** — it holds the collateral under its own address and delegates order-signing to the bot's session key via SignerRegistry. A stolen session key can trade the margin (revoke it) but can never move funds; withdrawals only leave through the vault's own LP-withdraw / manager-deallocate paths.

- Deploy: `forge script script/DeployMakerVault.s.sol --root contracts` with `PROTOCOL_ADMIN_ADDRESS`, `MM_MANAGER_ADDRESS`, `COLLATERAL_VAULT_ADDRESS`, `SETTLEMENT_ENGINE_ADDRESS`, `SIGNER_REGISTRY_ADDRESS` set. Record the address in the manifest and `MAKER_VAULT_ADDRESS`.
- Session key: generate the bot key with `node apps/market-maker/scripts/create-operator-wallet.mjs`, then delegate it: `vault-ops.mjs approve-signer <botAddr> [days]` (max 30d). Revoke with `revoke-signer`. The bot signs orders/cancels with this key on the vault's behalf; the matcher and engine accept it because SignerRegistry says it is approved.
- Fund flow: LP `deposit` → manager `allocate` (idle → the vault's own exchange collateral) → bot quotes → manager `deallocate` (exchange collateral → idle) → LP `withdraw` (idle only). Use `node apps/market-maker/scripts/vault-ops.mjs status|deposit|withdraw|allocate|deallocate|approve-signer|revoke-signer`.
- **Insurance fund must hold a working buffer.** A closing fill with realized profit is fronted from the insurance fund before the loser's loss is collected; if the reserve is smaller than that profit, `settleFill` reverts `InsufficientCollateral` (0x3a23d825). Seed it with `InsuranceFund.seed(amount)` from any funded account (kept at ~2 USDC on this testnet).
- Bot: configure `apps/market-maker/.env.example` (set `MM_TRADING_ACCOUNT` = the vault address, keystore = the session key), run `corepack pnpm --filter @templars/market-maker dev` (or `build` + `start`). Requires matcher, relay-indexer (risk snapshots + SignerRegistry delegations), and the live oracle. Orders are accepted only while the risk snapshot is fresh (`RISK_MAX_AGE_SECONDS`, default 20 s).
- The bot cancels its resting quotes on stale oracle (>`MM_ORACLE_STALE_SEC`) and re-derives the ladder from the on-chain oracle price each `MM_TICK_MS`; every fill costs the relay ~0.008 USDC in settlement gas, so watch relay balance when quoting tight.
- Restart safety: open orders persist in `MM_ORDERS_FILE` and are cancelled on startup; the matcher has no open-orders endpoint, so never delete this file while orders may be resting.
- On an engine redeploy the bot's `SETTLEMENT_ENGINE_ADDRESS` must be updated to the live engine (EIP-712 domain), or every order fails signature recovery. Carried-over positions keep their old `lastFundingIndex`; align the new engine's funding index (keeper `updateFunding`) or the first touch applies a spurious funding delta.

## Arc full-node fallback

The exchange does not embed Reth. Optionally run the official `circlefin/arc-node` full node and point HTTP/WSS environment variables at it; retain the public endpoint for failover. An Arc full node independently executes and verifies blocks but, under the current permissioned deployment, does not propose or vote.

## Controlled testnet artifacts

- `.runtime/keystores/*.json`, passwords, PostgreSQL data, journals and logs are ignored and must never be committed.
- `apps/relay-indexer/scripts/e2e-arc-testnet.mjs` verifies open/close/withdrawal.
- `apps/relay-indexer/scripts/e2e-risk-arc-testnet.mjs` temporarily lowers test-only margin, tests funding/liquidation, and restores the original config in `finally`.
- `deployments/arc-testnet/manifest.superseded.json` records the abandoned deployment with no user positions; it must never be used by services.
