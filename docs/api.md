# API and stream contract

All fixed-point monetary and quantity fields are decimal strings. Price, quantity, fee rate, and funding index use 18 decimals; collateral uses 6 decimals.

## Matcher

- `GET /health` — process and journal status.
- `GET /metrics` — Prometheus matcher gauges.
- `GET /v1/book` — aggregated bids/asks and command sequence.
- `GET /v1/fills` — in-memory fills since recovery.
- `POST /v1/orders` — EIP-712 signed order; returns generated matches.
- `DELETE /v1/orders/{account}/{clientOrderId}` — deterministic cancellation.
- `PUT /v1/risk/{account}` — internal only; requires `Authorization: Bearer …`.
- `GET /v1/risk/{account}` — authenticated internal risk-snapshot observability.
- `GET /ws` — tagged events: `book`, `fill`, `cancelled`.

Orders are limit orders. The engine applies price-time priority, partial fills, and decrement-and-cancel self-trade prevention. A nonce is single-use at the matcher; onchain cancellation and minimum nonce are authoritative at settlement.

The relay replays `GET /v1/fills` whenever its stream reconnects. Fill IDs use the deterministic order-expiry deadline, and PostgreSQL claims prevent duplicate concurrent submission. Submitted transactions are reconciled from their Arc receipt after restart.

## Relay/indexer

- `GET /health`, `GET /ready`.
- `GET /metrics` — indexer lag and relay gauges.
- `GET /v1/fills`.
- `GET /v1/accounts/{address}`.
- `GET /v1/transactions/{fillId}`.
- `GET /v1/reconcile`.
- `POST /v1/admin/rebuild` — authenticated administrative operation.
