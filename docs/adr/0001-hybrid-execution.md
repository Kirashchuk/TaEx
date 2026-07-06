# ADR-0001: Hybrid Rust matching and onchain settlement

**Status:** Accepted  
**Date:** 2026-07-06  
**Deciders:** Templar Labs technical owner

## Context

The milestone needs auditable custody and final positions without paying for every order and cancel onchain. It also explicitly requires a real matcher.

## Decision

Use a deterministic offchain Rust CLOB/risk layer, EIP-712 user orders, a least-privilege relay, and immutable Solidity custody/settlement on Arc Testnet.

## Options considered

| Option | Complexity | Cost | Latency | Trust consequence |
|---|---:|---:|---:|---|
| Hybrid Rust/onchain | High | Medium | Low | Matcher fairness must be journaled and auditable. |
| Fully onchain CLOB | Very high | High | Network-bound | Strong ordering transparency but excessive MVP scope/state. |
| Partner market layer | Medium | Medium | Partner-bound | Faster but fails the real-matcher objective and adds dependency. |

## Consequences

The chain remains authoritative for money and positions; the matcher is authoritative only for open-order priority. Journal integrity, replay, cancellation precedence, and relay availability become first-class risks.

