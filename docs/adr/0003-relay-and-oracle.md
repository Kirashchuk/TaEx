# ADR-0003: Single relay and controlled testnet oracle

**Status:** Accepted for capped testnet only  
**Date:** 2026-07-06

## Decision

Use one rotatable settlement relay role and one rotatable oracle-publisher role. The oracle adapter enforces positive price, monotonic sequence, maximum age, and bounded deviation. The relay cannot administer markets, risk, oracle, custody, or pause.

## Alternatives

- Threshold/multi-relay: stronger availability/compromise resistance, excessive operational scope for the milestone.
- Permissionless settlement: desirable later, but requires a fill authorization scheme and incentive model not yet reviewed.
- Direct production oracle: deferred until exact Arc feed availability, latency, confidence semantics, and contract addresses are independently validated.

## Consequences

Relay or publisher compromise can halt or manipulate the testnet market within configured bounds. Caps, pause, reduce-only, key rotation, staleness/deviation checks, and transparent events limit impact; this is not acceptable for public production.

