# Architecture and technology stack

## Runtime topology

```mermaid
flowchart LR
  UI[React + TypeScript terminal] -->|HTTP / WebSocket| M[Rust matcher and risk gate]
  UI -->|EIP-1193 + EIP-712| W[User wallet]
  M -->|deterministic fills| R[TypeScript relay]
  R -->|signed settlement| A[Arc Testnet contracts]
  A -->|logs| I[TypeScript indexer]
  I --> P[(PostgreSQL projection)]
  I -->|fresh onchain risk snapshots| M
  A --> X[Arc execution: Reth / EVM]
  X --> C[Malachite BFT consensus]
```

## Project stack

| Layer | Technology | Responsibility |
|---|---|---|
| Web | React 19, TypeScript, Vite, viem | Wallet connection, EIP-712 orders, CLOB/fill/account UI |
| Matching | Rust, Tokio, Axum | Price-time priority, STP, nonce/client-ID controls, pre-trade risk, append-only SHA-256 journal |
| Relay/indexer | Node.js, TypeScript, Hono, ethers, viem, ws | Least-privilege settlement signing, receipt recovery, event projection, reconciliation |
| Storage | PostgreSQL 17 | Disposable projection/cache; contracts remain authoritative |
| Contracts | Solidity 0.8.30, Foundry, OpenZeppelin | USDC custody, market/risk configuration, positions, funding, liquidation, insurance, pause |
| Network | Arc Testnet, chain ID 5042002 | USDC-native gas, EVM execution, deterministic finality |
| CI | GitHub Actions | Solidity unit/fuzz/invariant, Rust, TypeScript, build and RPC gates |

## Reth integration decision

Reth is already in the execution path. Arc separates Malachite consensus from a Reth-based EVM execution layer; the public Arc RPC currently reports `reth/v1.11.3`. Embedding Reth libraries in the exchange matcher would duplicate chain execution and couple order-book availability to node internals, so the application integrates at the JSON-RPC/WebSocket boundary.

For production-like infrastructure, run the official `circlefin/arc-node` full node and set `ARC_TESTNET_RPC_URL`/`ARC_TESTNET_WS_URL` to its local endpoints, retaining a managed endpoint for failover. A full node improves RPC control and independent verification, but official Arc documentation states that it does not propose or vote. `pnpm arc:check` verifies chain ID, HTTP/WSS, USDC code/decimals, and the Reth client string.

## Proposer status

As verified on 2026-07-06, Arc Testnet uses a permissioned validator set and one rotating proposer per consensus round. Neither current Arc documentation nor the official `circlefin/arc-node` repository exposes an “Arc Multi-Proposer Protocol” or an application-level exchange proposer API. An exchange-owned proposer therefore cannot be implemented honestly inside this repository: it requires Arc validator admission and/or a consensus-protocol change.

The exchange keeps deterministic sequencing, signed fills, replay protection, and auditable journals at the application layer. These controls do not claim block-proposer privileges. If Arc publishes a multi-proposer/builder interface later, integrate it behind a separate submission adapter and retain normal RPC submission as a safe fallback.

## Authoritative sources

- [Arc system overview](https://docs.arc.io/arc/concepts/system-overview)
- [Arc execution layer](https://docs.arc.io/arc/concepts/execution-layer)
- [Arc consensus layer](https://docs.arc.io/arc/concepts/consensus-layer)
- [Running an Arc node](https://docs.arc.io/arc/concepts/running-a-node)
- [Official Arc node repository](https://github.com/circlefin/arc-node)

