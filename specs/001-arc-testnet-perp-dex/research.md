# Research and contradiction register

**Verified:** 2026-07-06

## Source priority

The goal objective activates delivery. Within local materials, addendum v1.3 controls technical scope, v1.2 controls conservative framing, and v1.1/base/source packages provide historical context. Current official network documentation overrides stale network facts.

## Current verified Arc baseline

| Fact | Result | Evidence |
|---|---|---|
| Chain ID | `5042002` (`0x4cef52`) | Arc RPC endpoints docs and live `eth_chainId` |
| HTTP / WS | `https://rpc.testnet.arc.network` / `wss://rpc.testnet.arc.network` | Official docs; both live-tested |
| Explorer | `https://testnet.arcscan.app` | Official docs |
| USDC interface | `0x3600000000000000000000000000000000000000`, 6 decimals | Official address registry; live code and `decimals()` call |
| Native gas | USDC, 18-decimal native interface sharing the same balance | Arc stablecoin-native model |
| Execution | Reth; EVM target Prague | Arc network and infrastructure docs |
| Consensus/finality | Malachite BFT; committed blocks are final in under one second | Arc deterministic-finality docs |
| Block cadence | about 0.48 seconds; timestamps can repeat | Arc network/infrastructure docs |
| Special behavior | `PREVRANDAO == 0`; blob transactions unsupported | Arc infrastructure docs |
| USDC logs | unified 6-decimal `Transfer` stream at the USDC interface for native and ERC-20 movements | Current Arc indexing docs |

Live RPC evidence at review time: Reth `v1.11.3`, block ~50.47M, 1,798 bytes of code at USDC, `decimals() == 6`.

## Contradictions resolved

| Topic | Older local claim | Current decision | Reason |
|---|---|---|---|
| EVM hard fork | Osaka | Prague | Current official Arc docs are newer and network facts are unstable. |
| USDC transfer logs | separate native 18-decimal and ERC-20 6-decimal streams may double-count | one unified 6-decimal USDC `Transfer` stream | Current official Arc indexing docs explicitly changed the model. Protocol projections still use protocol events. |
| Reorg handling | retain generic reorg recovery | Arc committed blocks do not reorganize | Keep cursor rewind/idempotent backfill tests for RPC inconsistency and portability; do not claim Arc reorg risk. |
| Matcher path | v1.2 allows partner-first | goal requires real matcher | Implement internal Rust CLOB for the milestone; partner market layer remains out of scope. |
| Vault LP | early sources include ERC-4626 | v1.3 and goal omit it from required contracts | Defer vault products; CollateralVault is custody, not an LP investment vault. |
| Mainnet roadmap | early sources claim near-term mainnet/token | testnet only | Explicit objective and newest addendum prohibit mainnet and governance token. |

## Design findings

- Coinbase and Hyperliquid document price-time priority and explicit self-trade prevention/cancel precedence. The matcher therefore journals receipt sequence before acknowledgement and defines cancel-before-new-order precedence only by journal sequence.
- Pyth integration guidance treats staleness, confidence width, latency, adversarial update selection, same-block round trips, and availability gaps as protocol threats. Testnet uses a bounded publisher adapter and rejects risk increases on stale/deviating prices.
- Hyperliquid's public design supports checking margin both at order acceptance and again at match time, mark-based liquidation, capped periodic funding, and partial liquidation for large positions. The MVP mirrors those controls without copying venue-specific parameters.

## Fact / assumption / engineering decision

- **Fact:** Arc network parameters and special EVM behavior above.
- **Assumption:** a controlled BTC index publisher is sufficient for a capped demonstration.
- **Engineering decision:** immutable versioned contracts, isolated margin, one authorized relay, partial liquidation with full-close fallback, protocol-event projections, and append-only journal.

