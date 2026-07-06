# ADR-0002: Immutable versioned contracts

**Status:** Accepted  
**Date:** 2026-07-06

## Context

Upgradeable proxies reduce migration work but add admin, storage-layout, and implementation-swap risk to an unaudited MVP.

## Decision

Deploy immutable versioned contracts. Configuration changes are role-gated and bounded. Code changes use a new deployment, paused migration, manifest update, and explicit user withdrawal path.

## Consequences

Emergency code patching is slower, but the deployed bytecode is stable and easier to reason about. Rollback means pause and redeploy, not implementation substitution.

