# ADR-0004: Use Arc's Reth RPC boundary; do not claim an exchange proposer

**Status:** Accepted  
**Date:** 2026-07-06  
**Deciders:** Templar Labs engineering

## Context

Arc executes EVM transactions with Reth and reaches finality through Malachite BFT with a permissioned validator set. The project needs independent infrastructure and fair exchange sequencing, but Arc currently offers no documented application-level multi-proposer interface.

## Decision

Use Reth through Arc-compatible HTTP/WSS RPC. Support an optional self-hosted official Arc full node as primary RPC with managed failover. Keep order sequencing in the deterministic Rust matcher, and explicitly exclude validator/proposer claims until Arc publishes and admits such an integration.

## Options considered

| Option | Complexity | Operational control | Protocol correctness |
|---|---:|---:|---:|
| Public/managed Arc Reth RPC | Low | Medium | High |
| Self-hosted official Arc full node | Medium | High | High; node does not propose/vote |
| Embed generic Reth in matcher | High | Low | Low; not an Arc consensus participant |
| Build an exchange “multi-proposer” now | Very high | Unknown | Unsupported by current Arc protocol |

## Consequences

- The exchange can independently validate RPC behavior and fail over without coupling matching to node code.
- Fairness guarantees remain application-level and auditable, not consensus-level.
- Validator/proposer participation remains an external Arc governance/admission dependency.
- A future proposer/builder adapter requires a new ADR, threat model update, and adversarial test campaign.

