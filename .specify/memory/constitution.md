# Templars Exchange Constitution

## Non-negotiable principles

1. Arc Testnet only. Mainnet, real capital, and production user access are out of scope.
2. Onchain custody, collateral, positions, funding, fills, and liquidation outcomes are authoritative. Databases are projections.
3. Monetary arithmetic is fixed-point integer arithmetic. ERC-20 USDC is 6 decimals; base quantity, prices, and rates are 18 decimals. Floating point is forbidden in accounting and risk paths.
4. Every state-changing interface is typed, authenticated, idempotent where retries are possible, and auditable.
5. Secrets are read only from environment variables or managed signers. Keys are never committed, logged, or accepted as CLI arguments by shared deployment scripts.
6. Trading automation has pause and reduce-only controls. No irreversible financial action occurs without explicit operator authorization.
7. Tests are release gates: Solidity unit/fuzz/invariant, Rust unit/property/integration, API, frontend, end-to-end, Arc RPC, and restart/reconciliation scenarios.
8. Critical invariants are collateral conservation, solvency, valid margin, funding once per epoch, authorized fills, replay prevention, bounded open interest, and deterministic reconciliation.
9. Matcher fairness is price-time priority with journal-before-ack, deterministic sequence numbers, explicit cancellation precedence, and self-trade prevention.
10. All testnet expansion remains capped until external contract and economic review. Testnet completion is not a production-security claim.

## Engineering gates

- CI must pass formatting, linting, type checks, tests, secret scanning, dependency audit, and reproducible build checks.
- Any change to units, signatures, margin, funding, liquidation, authorization, or event schemas requires a specification and migration/replay analysis.
- Emergency paths must be tested and documented before deployment.

