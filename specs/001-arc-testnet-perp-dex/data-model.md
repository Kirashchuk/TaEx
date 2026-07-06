# Data model and units

## Units

| Value | Unit |
|---|---|
| Collateral, fees, realized PnL | USDC 1e6 |
| Base quantity / position size | signed 1e18 |
| Price | USDC per base, 1e18 |
| Rates / margin / funding | 1e18 |
| Epoch | monotonic integer |

Rounding: margin and trader charges round up; credits and available collateral round down; signed PnL uses explicit direction-aware division; every remainder is assigned to the insurance/protocol residual account.

## EIP-712 Order

`account, marketId, quantity, limitPrice, nonce, expiry, maxFeeRate, reduceOnly, clientOrderId`

The signed quantity is positive buy / negative sell. The matcher supplies the bounded absolute fill quantity. A fill references both signed orders, their hashes, match sequence, price, quantity, deadline, and fee rates.

## Core entities

- Market: ID, oracle, active/reduce-only/paused status, tick/lot/min-notional.
- RiskConfig: IM/MM/liquidation fee, max OI, max position, leverage, oracle age/deviation, funding cap.
- Position: signed size, entry price, realized PnL, last cumulative funding index.
- Account collateral: deposited internal balance less realized charges and credits.
- Order state: hash, total quantity, filled quantity, nonce state, cancellation state.
- Journal record: version, sequence, timestamp, command type, canonical payload, outcome hash.
- Projection cursor: chain ID, deployment block, last block/transaction/log index, block hash.

