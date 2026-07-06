# Implementation plan

## Architecture

- `contracts/`: immutable Foundry contracts using OpenZeppelin 5.6.1.
- `services/`: Rust workspace for deterministic domain math, CLOB, journal/replay, pre-trade risk, REST/WS API, and simulations.
- `apps/relay-indexer/`: TypeScript/viem relay, event indexer, PostgreSQL projection, reconciliation, and transaction status API.
- `apps/web/`: React/Vite/wagmi trader UI.
- `packages/shared/`: schemas, ABI/address manifests, chain config, and EIP-712 definitions.
- `ops/`: Docker Compose, metrics, deployment/smoke/recovery scripts, and CI.

## ADR summary

1. Hybrid Rust CLOB plus onchain settlement over fully onchain or partner execution.
2. Immutable versioned contracts over upgradeable proxies.
3. Single least-privilege relay for MVP, with rotation and pause, over threshold complexity.
4. Controlled testnet publisher with staleness/deviation controls; production provider deferred.
5. PostgreSQL projection plus append-only matcher journal; chain and journal remain authoritative by domain.

## Verification strategy

Tests are written alongside each slice. Contract invariants and domain property tests precede API/UI integration. Arc RPC read-only verification precedes funded deployment; deployment and end-to-end evidence require an explicitly funded testnet signer.

