# Test report — 2026-07-06

## Automated verification

- Solidity: 11 settlement/risk/authorization unit scenarios, 2 fuzz properties × 1,000 runs, and collateral-solvency invariant testing with 256 runs / 32,768 calls.
- Rust: 8 matcher, STP, risk, EIP-712 and hash-chained journal tests; Clippy with warnings denied; expired accepted orders successfully recover from the historical journal.
- TypeScript: strict typecheck/build; 3 relay/indexer tests including stable matcher-fill identity across fee configuration.
- Frontend: production build, market-feed tests, desktop 1280×720 and mobile 390×844 visual/interaction QA without console errors.
- Arc transport: HTTP and WSS chain ID `5042002`, USDC interface code and 6 decimals, client `reth/v1.11.3`.

## Live Arc Testnet lifecycle

- Final contracts deployed at block `50501741`; code and all requested roles verified onchain.
- Relay wallet created as an encrypted keystore and funded with testnet USDC gas.
- Two independent encrypted trader wallets completed deposit → EIP-712 order → Rust matcher → relay settlement → close → withdrawal.
- Opening settlement: `0x38c9300b4663ddad7ebf7d60f2efc2468ce5e858c982e8068a46dd4ddba7b15e`.
- Closing settlement: `0x4ca41baf4772ae2e7ed23e25fc1ae4a0cea3eb86572491615937951b3920bf1f`.
- Funding/liquidation scenario: funding epoch update, long liquidation, short liquidation, final system exposure `0`, vault solvent, no bad debt.
- PostgreSQL fallback: isolated local PostgreSQL 17 cluster on `127.0.0.1:55432`, migrations, projection rebuild, restart and clean reconciliation passed without Docker.
- Recovery: matcher journal replay, relay receipt recovery, fee-change replay guard, stale-oracle reconnect, indexer cursor/reconciliation all exercised.

## Current operational gates

- `GET /v1/reconcile`: clean; indexer lag: `0`; relay failed gauge: `0` after controlled probe records were archived as discarded.
- The controlled testnet oracle is intentionally short-lived (`30s`). Run `scripts/run-testnet-oracle.ps1` during trading sessions; a production oracle and independent security audit remain required before public/mainnet use.
- Explorer source-code verification is not automated by the current Arc explorer workflow; bytecode presence and deployment receipts are recorded in `deployments/arc-testnet/manifest.json`.
