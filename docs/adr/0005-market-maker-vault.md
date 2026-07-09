# ADR-0005: Market-maker vault (MakerVault + operator EOA + quoting bot)

**Status:** Accepted for capped testnet only
**Date:** 2026-07-07

## Context

The BTC-PERP book has no resting liquidity. Both the matcher (`domain.rs::verify_inner`)
and `SettlementEngine._validateOrder` require `ecrecover(orderHash) == order.account`,
so a trading account must be an EOA — a contract cannot sign orders (no EIP-1271 path
without redeploying the engine). `CollateralVault.depositFor(account, amount)` lets any
payer fund another account's exchange collateral, and `SettlementEngine.accountState`
exposes collateral + unrealized PnL (equity) for any account on-chain.

Matcher operational constraints that shape the bot: orders are accepted only while the
account's risk snapshot is ≤5 s old and the snapshot timestamp is the oracle publish
time (25 s cadence) — placement happens in short windows after each publish; nonces and
clientOrderIds are unique-forever per account; STP is decrement-and-cancel, so quoting
both sides self-safely; resting orders are NOT purged at expiry, so an expired quote can
still match and produce a fill the relay discards — quotes must be cancelled explicitly,
expiry is only a backstop. Fills must land within `maxPriceDeviation` (5%) of the oracle
mark or settlement reverts. The matcher margin gate ignores open orders (only resulting
position vs collateral), so the bot must budget its own aggregate exposure or risk
settlement-time `InsufficientMargin` reverts that burn relay gas.

## Decision

Three-part module:

1. **`MakerVault` contract** — LP-facing vault holding USDC and minting ERC20 shares at
   NAV. NAV = idle USDC in the vault + max(0, operator account equity read from
   `SettlementEngine.accountState`). The operator (bot EOA) is allocated funds via
   `CollateralVault.depositFor(operator, amount)`; funds return by the operator calling
   `CollateralVault.withdraw(amount, makerVault)`. Withdrawals are instant only from
   idle balance; the operator maintains an idle buffer.
2. **Operator EOA** — dedicated exchange account used exclusively for vault trading; its
   key lives with the bot (encrypted keystore, same pattern as the relay).
3. **`apps/market-maker` bot** — quotes a ladder of limit orders around the oracle mid
   (configurable spread, levels, size), skews quotes against inventory, enforces an
   aggregate exposure budget (position + open orders) within collateral × IMR, requotes
   in the post-publish window, cancels explicitly before expiry, and stops quoting on
   stale oracle / matcher outage / low gas.

## Alternatives

- **Bot-only EOA (no contract):** fastest to liquidity, but no LP deposits, no share
  accounting, nothing "vault" about it; retained as a degenerate mode (vault with a
  single LP).
- **EIP-1271 contract trading account:** the vault itself signs via approved-signer
  registry; architecturally cleaner (custody never leaves the contract) but requires
  redeploying SettlementEngine + matcher signature changes — same mechanism as the
  planned session-key work (Phase 4); deferred to that redeploy.
- **AMM-style on-chain liquidity (vAMM/pool):** bypasses the CLOB instead of feeding it;
  contradicts the goal of a populated order book.

## Consequences

- Custody trust: after `allocate`, funds sit under the operator EOA's exchange account;
  a compromised operator key can trade them away (not withdraw to itself faster than
  LPs can observe, but losses are possible). Acceptable on capped testnet; the EIP-1271
  redeploy removes this hole and MUST precede any real-value use.
- NAV reads revert while the oracle is stale (>30 s) — deposits/withdrawals fail closed
  during oracle outages; correct but user-visible.
- The operator account must hold nothing but vault funds, or NAV double-counts.
- Each fill costs the relay ~0.008 USDC gas; passive quoting means fills arrive at taker
  rate, but gas monitoring (Phase 0) becomes more urgent.
- Matcher journal grows with every place/cancel; requote thresholds keep churn bounded.

## Addendum — v2 self-custody (2026-07-09, supersedes the operator-EOA decision)

Once SettlementEngine was redeployed for Phase-4 session keys (SignerRegistry +
`isApproved` checks in `settleFill`), the EIP-1271-style option above became available
without further engine work, so we took it. **The MakerVault contract is now itself the
exchange trading account:** `allocate` deposits into the vault's own collateral
(`depositFor(address(this))`), NAV reads `accountState(address(this))`, and the bot's key
is a *delegated session signer* the vault approves via `approveSessionSigner` →
`SignerRegistry.approveSigner`. Orders and cancels carry `account = vault`, signed by the
session key; the matcher (`verify_delegated` for orders, new `verify_cancel_delegated` for
cancels) and the engine accept them because the signer is a live delegate.

This **closes the custody hole**: a stolen session key can only trade the vault's margin
until it is revoked — it cannot withdraw funds, because custody never leaves the vault
contract (withdrawals go through the vault's LP `withdraw` / manager `deallocate`, both
gated on vault roles, not the session key). The operator-EOA model in the original
decision is retired.

Two operational facts surfaced during the live migration and are now load-bearing:
- **Insurance-fund buffer is required.** `settleFill` pays a closing fill's winner *from*
  the insurance fund before collecting the loser's loss, so the reserve must exceed the
  largest single fronted profit or settlement reverts `InsufficientCollateral`. Kept ~2
  USDC on testnet via `InsuranceFund.seed`.
- **Engine-redeploy coupling.** The bot's signing domain (`SETTLEMENT_ENGINE_ADDRESS`)
  must equal the engine the matcher runs; carried-over positions retain their old
  `lastFundingIndex`, so the new engine's funding index must be aligned or the first touch
  applies a spurious funding delta.

Live: MakerVault `0x0136253CA34aC94b1C3878836A2432656f995082` (Arcscan-verified), session
signer `0x765a…f356`, seeded 15 USDC LP / 12 allocated; delegated place and cancel both
proven against the running matcher.
