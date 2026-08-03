# Feature Specification: Templars Exchange (TaEX) — Arc Testnet MVP

**Status:** Accepted for implementation  
**Date:** 2026-07-06  
**Scope owner:** Templar Labs  
**Target:** Arc Testnet only

## Objective

Deliver one complete BTC-PERP lifecycle through a real Rust matcher and Arc Testnet settlement: obtain test USDC, connect a wallet, deposit collateral, place and cancel signed orders, match partial/full fills, update positions and PnL, apply funding once per epoch, liquidate an unsafe isolated position, reconstruct state after restart, and withdraw available collateral.

## Prioritized user stories

### P1 - Collateral lifecycle

A testnet trader connects an Arc wallet, approves the official USDC ERC-20 interface, deposits 6-decimal collateral, observes the onchain credit, and withdraws only collateral not required by margin.

**Independent acceptance:** deposit and withdrawal transactions succeed on Arc Testnet; invalid and margin-breaking withdrawals revert; UI links receipts to Arcscan.

### P1 - Fair signed-order execution

A trader signs an EIP-712 limit order. The API validates it, the Rust matcher applies price-time priority and self-trade prevention, and the relay settles an authorized fill atomically onchain.

**Independent acceptance:** two controlled accounts produce a real partial and full fill; bad signatures, expired orders, cancelled nonces, overfills, price violations, replayed fill IDs, and unauthorized relays fail.

### P1 - Isolated risk and position lifecycle

The system computes fixed-point notional, margin, realized/unrealized PnL, and conservative rounding for BTC-PERP. Risk-increasing orders fail when limits are breached; closing and flipping positions preserve value.

**Independent acceptance:** increase, reduce, close, and flip tests pass at boundary values; open interest and account position caps hold.

### P1 - Funding and liquidation

An authorized keeper advances a bounded cumulative funding index once per epoch. A stale or deviating oracle blocks risk increases and liquidation. A valid price can trigger controlled partial liquidation and insurance coverage of an eligible deficit.

**Independent acceptance:** duplicate epochs and stale prices fail; long/short funding conserves value subject to an explicitly recorded rounding residual; liquidation restores a margin buffer or closes the position; insurance debits cannot exceed a recorded deficit.

### P1 - Recovery and observability

The matcher journals before acknowledgement. The indexer consumes ordered protocol events, persists a cursor, backfills after interruption, rebuilds projections from the deployment block, and reconciles against contract views.

**Independent acceptance:** restart and duplicate-delivery tests yield identical order books and projections; HTTP/WS health, metrics, structured logs, and reconciliation status are visible.

### P2 - Operator safety

Distinct admin, market-admin, risk-admin, relay, oracle-publisher, keeper, and pauser roles control narrowly scoped actions. Operators can pause or set one market reduce-only without trapping safe withdrawals.

**Independent acceptance:** authorization matrix tests pass; paused markets cannot increase risk; reduce-only closes remain possible with a valid oracle.

## Functional requirements

- FR-001: support exactly BTC-PERP, isolated USDC margin, fixed risk parameters, controlled market makers, and capped OI for MVP.
- FR-002: use Arc Testnet chain ID 5042002 and official USDC interface `0x3600000000000000000000000000000000000000`.
- FR-003: implement CollateralVault, MarketRegistry, RiskConfig, PositionLedger, SettlementEngine, InsuranceFund, and OracleAdapter.
- FR-004: separate native USDC gas precision (18) from ERC-20 collateral precision (6).
- FR-005: support deposit, safe withdrawal, order place/cancel, partial/full fills, position increase/reduce/close/flip, fees, funding, liquidation, insurance deficit, pause, reduce-only, and recovery.
- FR-006: define EIP-712 domain by protocol name/version, chain ID, and SettlementEngine address.
- FR-007: track per-order filled quantity, per-user nonce cancellation, minimum valid nonce, and one-time fill IDs.
- FR-008: journal accepted, rejected, cancelled, and matched commands using monotonic market sequence numbers.
- FR-009: publish REST and WebSocket interfaces for health, market, book, orders, fills, account state, and transaction status.
- FR-010: index protocol-specific events in `(blockNumber, transactionIndex, logIndex)` order and rebuild from deployment block.
- FR-011: use current Arc unified USDC Transfer behavior only for wallet transfer history; protocol accounting derives from protocol events and contract state.
- FR-012: implement staleness, confidence/deviation, zero-price, sequence, and circuit-breaker controls around the testnet oracle publisher.
- FR-013: expose desktop and mobile React/TypeScript UI with wallet/network validation, order book, order entry, balances, positions, fills, funding, liquidation state, and Arcscan links.
- FR-014: provide reproducible deployment, role verification, smoke, rollback/versioned redeploy, incident, and recovery commands.

## Explicit non-goals

Fully onchain CLOB, cross/portfolio margin, multi-collateral, permissionless markets, governance token, liquidity mining, public retail production access, production ADL, direct AMP integration, vault LP products, and mainnet deployment.

## Success criteria

- SC-001: all required local suites and Arc RPC integration checks pass in CI-compatible commands.
- SC-002: contracts are reproducibly deployed to Arc Testnet and recorded in a checksummed manifest.
- SC-003: controlled end-to-end BTC-PERP open/close, funding, liquidation, pause, restart, and withdrawal flows produce traceable evidence.
- SC-004: no unresolved critical/high finding or critical invariant failure remains.
- SC-005: documentation identifies every mock, external dependency, unverified assumption, and residual risk.

## Assumptions and gates

- The objective is explicit CEO activation of the testnet build and overrides older candidate-only priority language.
- A role-controlled publisher is acceptable on testnet; selecting a production oracle is deferred and must not be represented as solved.
- External legal, MM liquidity commitments, managed signer/HSM, multisig, and independent audit remain gates for private alpha, not blockers for a capped testnet milestone.

