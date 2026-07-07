# Threat model

## Assets and trust boundaries

Assets: test USDC custody, collateral claims, positions/PnL, order authorization and priority, oracle/funding state, insurance reserve, admin/relay/publisher keys, journal and projections.

Boundaries: untrusted browser/wallet; public API; centralized matcher/risk process; relay signer; oracle publisher; Arc RPC; immutable contracts; PostgreSQL projection; operator roles.

## Critical threats and controls

| Threat | Severity | Primary controls | Required evidence |
|---|---|---|---|
| Signature/domain/nonce/fill replay | Critical | EIP-712 domain, signer recovery, per-order fill accounting, nonce cancel/min nonce, one-time fill ID | unit/fuzz/replay tests |
| Collateral/PnL/funding creation | Critical | fixed units, atomic two-leg settlement, conservation invariants, explicit residual account | invariant/property tests |
| Insolvent withdrawal | Critical | onchain post-withdraw margin check using fresh mark | boundary/invariant tests |
| Stale/manipulated oracle | Critical | age, sequence, deviation, confidence policy, reduce-only fallback, liquidation stop | stale/jump/replay simulations |
| Matcher equivocation/front-running | High | journal-before-ack, monotonic sequence, price-time priority, deterministic replay, public policy | replay and fairness tests |
| Cancel/fill race | High | single journal sequence defines precedence; onchain nonce/fill checks are final | concurrent scenario tests |
| Self-trade/wash behavior | High | owner-group STP with decrement-and-cancel default; audit events | STP matrix tests |
| Relay compromise | Critical | least privilege, caps, replay controls, pause/rotation, managed signer gate | authorization and incident drill |
| Admin/publisher compromise | Critical | separate roles, bounded configs, multisig-ready ownership, event audit | role matrix tests |
| Reentrancy/token anomalies | Critical | SafeERC20, nonReentrant custody, balance-delta check, checks-effects-interactions | malicious token/reentrancy tests |
| Precision/overflow/sign bug | Critical | full-precision mulDiv, checked casts, conservative rounding | fuzz/property boundary tests |
| Liquidation grief/bad debt | Critical | mark-based health, partial size cap, keeper role, fee/payout caps, insurance accounting, market pause | stress simulation |
| Funding duplication | Critical | explicit monotonic epoch and cumulative index | duplicate/restart tests |
| Projection divergence | High | idempotent event key, ordered cursor, backfill/rebuild, contract reconciliation | restart/duplicate/gap tests |
| API/WS denial of service | High | schema limits, body/order/rate caps, bounded queues, backpressure | load and malformed-input tests |
| Secret leakage | Critical | env/managed signer only, redaction, ignored secret files, CI scan | secret scan |

## Residual testnet risks

No external audit, economic review, production oracle, HSM/multisig, legal access policy, or committed liquidity is included. Centralized matcher availability and fairness remain operator trust. Testnet USDC has no monetary value but contract defects still invalidate technical evidence.


## Network exposure invariant (Phase 3)

The only listener allowed on non-loopback interfaces is the web dev server (port 5173). The matcher (8080) and relay/indexer API (8787) bind `127.0.0.1` and are reached from browsers exclusively through the vite proxy (`/matcher-api`, `/matcher-ws`, `/relay-api`), which keeps every browser call same-origin:

- the matcher **refuses to start** on a non-loopback `MATCHER_BIND` unless `MATCHER_ALLOW_NONLOCAL=1` is set explicitly;
- the relay API binds `API_HOST` (default `127.0.0.1`);
- matcher CORS is an allowlist (`MATCHER_CORS_ORIGINS`, default local dev origins) instead of permissive.

API hardening on the matcher:

- **Cancel authentication**: `DELETE /v1/orders/{account}/{clientOrderId}` requires an EIP-712 `CancelOrder(account, clientOrderId, timestamp)` signature by the order owner; the timestamp must be within ±120 s, which bounds replay to a window in which the order is already gone.
- **Rate limiting**: token buckets per account plus a global bucket on order placement and cancels (`RATE_LIMIT_ORDERS_PER_SEC`/`_BURST`, `RATE_LIMIT_GLOBAL_PER_SEC`/`_BURST`); the matcher sits behind the single-origin proxy, so source IPs are not a usable key.
- **Reconciliation cron**: the keeper polls `GET /v1/reconcile` every `RECONCILE_INTERVAL_SECONDS` (default 10 min) and writes an alert to `.runtime/alerts.log` on any projection/on-chain mismatch.
