import { readFileSync } from "node:fs";
import { BTC_PERP_MARKET_ID } from "@templars/shared";
import { Contract, JsonRpcProvider, Wallet, type BaseWallet } from "ethers";
import WebSocket from "ws";
import { loadConfig, type BotConfig } from "./config.js";
import { InventoryTracker } from "./inventory.js";
import { MatcherClient, MatcherRejection, type BookSnapshot } from "./matcher.js";
import { freshClientOrderId, nonceAllocator, signCancel, signOrder } from "./orders.js";
import { clampPostOnly, computeQuotes, type MarketParams, type QuoteParams } from "./quoting.js";
import { reconcile, type OpenOrder } from "./reconcile.js";
import { OrderStore } from "./state.js";

const ARC_CHAIN_ID = 5_042_002;
const WAD = 10n ** 18n;

const oracleAbi = ["function getPrice(bytes32) view returns (uint256,uint256,uint256,uint256)"];
const ledgerAbi = [
  "function getPosition(address,bytes32) view returns ((int256 size,uint256 entryPrice,int256 realizedPnl,int256 lastFundingIndex))",
];
const vaultAbi = ["function collateralOf(address) view returns (uint256)"];
const engineAbi = ["function registry() view returns (address)", "function riskConfig() view returns (address)"];
const registryAbi = [
  "function getMarket(bytes32) view returns ((address oracleAdapter,uint256 tickSize,uint256 lotSize,uint256 minNotional,bool active,bool reduceOnly,bool paused))",
];
const riskConfigAbi = [
  "function getConfig(bytes32) view returns ((uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
];

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

interface WsFillOrder {
  order: { account: string; quantity: string; clientOrderId: string };
}

interface WsFill {
  maker: WsFillOrder;
  taker: WsFillOrder;
  quantity: string;
}

class MarketMaker {
  private readonly open = new Map<string, OpenOrder>();
  private readonly inventory = new InventoryTracker();
  private readonly nextNonce = nonceAllocator();
  private collateralUsdc = 0n;
  private lastChainRefresh = 0;
  private stopped = false;

  /** The exchange account the bot quotes for. Equals the vault address in the
   * self-custody model (wallet is then just a delegated session signer), or the
   * wallet's own address in the legacy operator-EOA model. */
  private readonly account: string;

  constructor(
    private readonly config: BotConfig,
    private readonly wallet: BaseWallet,
    private readonly matcher: MatcherClient,
    private readonly store: OrderStore,
    private readonly contracts: {
      oracle: Contract;
      ledger: Contract;
      vault: Contract;
    },
    private readonly market: MarketParams,
  ) {
    this.account = config.tradingAccount ?? wallet.address;
  }

  private get quoteParams(): QuoteParams {
    return {
      levels: this.config.levels,
      baseSpreadBps: this.config.baseSpreadBps,
      levelSpacingBps: this.config.levelSpacingBps,
      lotsPerLevel: this.config.lotsPerLevel,
      maxInventoryLots: this.config.maxInventoryLots,
      maxSkewBps: this.config.maxSkewBps,
      utilizationBps: this.config.utilizationBps,
    };
  }

  async start(): Promise<void> {
    for (const order of this.store.load()) {
      await this.cancelOrder(order.clientOrderId).catch(() => undefined);
    }
    this.store.save([]);
    log("startup", { account: this.account, signer: this.wallet.address, dryRun: this.config.dryRun });
    this.connectWs();
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        await this.tick();
      } catch (error) {
        log("tick-error", { error: error instanceof Error ? error.message : String(error) });
      }
      // Public-RPC throttling starts around 1 s polling; default 2 s still
      // lands inside every ~4 s post-publish acceptance window.
      const elapsed = Date.now() - startedAt;
      await new Promise((resolve) => setTimeout(resolve, Math.max(200, this.config.tickMs - elapsed)));
    }
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    await this.cancelAll("shutdown");
  }

  private async tick(): Promise<void> {
    const now = Math.floor(Date.now() / 1_000);
    const [price, publishTime] = (await this.contracts.oracle.getFunction("getPrice")(BTC_PERP_MARKET_ID)) as [
      bigint,
      bigint,
    ];
    const age = now - Number(publishTime);
    if (price <= 0n || age > this.config.oracleStaleSec) {
      if (this.open.size > 0) {
        log("oracle-stale", { ageSeconds: age, action: "cancel-all" });
        await this.cancelAll("oracle-stale");
      }
      return;
    }

    if (now - this.lastChainRefresh >= this.config.chainRefreshSec) {
      await this.refreshChainState(now);
    }

    const desired = clampPostOnly(
      computeQuotes(price, this.inventory.lots, this.collateralUsdc, this.market, this.quoteParams),
      ...this.foreignBest(await this.matcher.book()),
      this.market.tickSize,
    );
    const plan = reconcile([...this.open.values()], desired, {
      repriceThresholdBps: this.config.repriceThresholdBps,
      now,
      expiryRenewSec: this.config.expiryRenewSec,
    });

    for (const order of plan.cancel) {
      if (this.config.dryRun) {
        log("dry-cancel", { clientOrderId: order.clientOrderId, price: order.price.toString() });
      } else {
        await this.cancelOrder(order.clientOrderId);
      }
      this.open.delete(order.clientOrderId);
    }

    // The matcher only accepts orders while its risk snapshot (stamped with
    // the oracle publish time) is at most 5 s old — place right after a
    // publish, retry next window on 422.
    const inWindow = age >= 1 && age <= 5;
    if (plan.place.length > 0 && inWindow) {
      for (const quote of plan.place) {
        const lotsWad = quote.lots * this.market.lotSize;
        const clientOrderId = freshClientOrderId();
        const intent = {
          account: this.account,
          quantityWad: quote.side === "buy" ? lotsWad : -lotsWad,
          priceWad: quote.price,
          nonce: this.nextNonce(),
          expiry: now + this.config.orderExpirySec,
          maxFeeRate: this.config.maxFeeRate,
          reduceOnly: false,
        };
        if (this.config.dryRun) {
          log("dry-place", { side: quote.side, price: quote.price.toString(), lots: quote.lots.toString() });
          continue;
        }
        const wire = await signOrder(this.wallet, this.config.settlementEngine, intent, clientOrderId);
        try {
          const fills = await this.matcher.place(wire);
          this.open.set(clientOrderId, {
            clientOrderId,
            side: quote.side,
            price: quote.price,
            lots: quote.lots,
            remainingLots: quote.lots,
            expiry: intent.expiry,
            nonce: intent.nonce,
          });
          log("placed", {
            side: quote.side,
            price: quote.price.toString(),
            lots: quote.lots.toString(),
            immediateFills: fills.length,
          });
        } catch (error) {
          if (error instanceof MatcherRejection && error.status === 422) {
            log("place-rejected", { side: quote.side, price: quote.price.toString(), reason: error.message });
          } else {
            throw error;
          }
        }
      }
    }
    this.store.save([...this.open.values()]);
  }

  private async refreshChainState(now: number): Promise<void> {
    const [position, collateral] = await Promise.all([
      this.contracts.ledger.getFunction("getPosition")(this.account, BTC_PERP_MARKET_ID) as Promise<{
        size: bigint;
      }>,
      this.contracts.vault.getFunction("collateralOf")(this.account) as Promise<bigint>,
    ]);
    this.inventory.onChainRefresh(position.size / this.market.lotSize, now);
    this.collateralUsdc = collateral;
    this.lastChainRefresh = now;
    log("chain-state", {
      positionLots: this.inventory.lots.toString(),
      collateralUsdc: collateral.toString(),
    });
  }

  /** Best bid/ask excluding levels made up entirely of our own resting orders. */
  private foreignBest(book: BookSnapshot): [bigint | undefined, bigint | undefined] {
    const halfTick = Number(this.market.tickSize) / 2;
    const ourQuantityAt = (side: "buy" | "sell", levelPrice: number): number => {
      let total = 0;
      for (const order of this.open.values()) {
        if (order.side !== side) continue;
        if (Math.abs(Number(order.price) - levelPrice) < halfTick) {
          total += Number(order.remainingLots * this.market.lotSize);
        }
      }
      return total;
    };
    const firstForeign = (levels: { price: number; quantity: number }[], side: "buy" | "sell"): bigint | undefined => {
      for (const level of levels) {
        if (level.quantity > ourQuantityAt(side, level.price) + halfTick / 2 ** 20) {
          const aligned = BigInt(Math.round(level.price / Number(this.market.tickSize)));
          return aligned * this.market.tickSize;
        }
      }
      return undefined;
    };
    return [firstForeign(book.bids, "buy"), firstForeign(book.asks, "sell")];
  }

  private async cancelAll(reason: string): Promise<void> {
    for (const order of [...this.open.values()]) {
      if (!this.config.dryRun) {
        await this.cancelOrder(order.clientOrderId).catch(() => undefined);
      }
      this.open.delete(order.clientOrderId);
    }
    this.store.save([]);
    log("cancelled-all", { reason });
  }

  private async cancelOrder(clientOrderId: string): Promise<void> {
    const auth = await signCancel(this.wallet, this.config.settlementEngine, this.account, clientOrderId);
    await this.matcher.cancel(this.account, clientOrderId, auth);
  }

  handleWsMessage(raw: string): void {
    let event: { type?: string; data?: unknown };
    try {
      event = JSON.parse(raw) as { type?: string; data?: unknown };
    } catch {
      return;
    }
    if (event.type !== "fill" || event.data === null || typeof event.data !== "object") return;
    const fill = event.data as WsFill;
    const now = Math.floor(Date.now() / 1_000);
    for (const role of [fill.maker, fill.taker]) {
      if (role.order.account.toLowerCase() !== this.account.toLowerCase()) continue;
      const filledWad = BigInt(fill.quantity);
      const filledLots = filledWad / this.market.lotSize;
      const delta = role.order.quantity.startsWith("-") ? -filledLots : filledLots;
      this.inventory.onFill(delta, now);
      const open = this.open.get(role.order.clientOrderId);
      if (open) {
        open.remainingLots -= filledLots;
        if (open.remainingLots <= 0n) this.open.delete(role.order.clientOrderId);
      }
      log("fill", {
        clientOrderId: role.order.clientOrderId,
        deltaLots: delta.toString(),
        inventoryLots: this.inventory.lots.toString(),
      });
    }
    this.store.save([...this.open.values()]);
  }

  private connectWs(): void {
    if (this.stopped) return;
    const socket = new WebSocket(this.config.matcherWsUrl);
    socket.on("message", (data) => this.handleWsMessage(String(data)));
    socket.on("open", () => log("ws-connected"));
    const retry = (): void => {
      socket.removeAllListeners();
      if (!this.stopped) setTimeout(() => this.connectWs(), 3_000);
    };
    socket.on("close", retry);
    socket.on("error", retry);
  }
}

async function loadWallet(config: BotConfig, provider: JsonRpcProvider): Promise<BaseWallet> {
  if (config.privateKey) return new Wallet(config.privateKey, provider);
  if (!config.keystorePath || !config.keystorePassword) throw new Error("missing operator key configuration");
  const decrypted = await Wallet.fromEncryptedJson(readFileSync(config.keystorePath, "utf8"), config.keystorePassword);
  return decrypted.connect(provider) as BaseWallet;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const provider = new JsonRpcProvider(config.rpcUrl, ARC_CHAIN_ID, { staticNetwork: true });
  const wallet = await loadWallet(config, provider);
  const engine = new Contract(config.settlementEngine, engineAbi, provider);
  const registry = new Contract((await engine.getFunction("registry")()) as string, registryAbi, provider);
  const riskConfig = new Contract((await engine.getFunction("riskConfig")()) as string, riskConfigAbi, provider);
  const marketRow = (await registry.getFunction("getMarket")(BTC_PERP_MARKET_ID)) as {
    tickSize: bigint;
    lotSize: bigint;
    minNotional: bigint;
  };
  const riskRow = (await riskConfig.getFunction("getConfig")(BTC_PERP_MARKET_ID)) as {
    initialMarginRate: bigint;
    maxPriceDeviation: bigint;
  };
  const market: MarketParams = {
    tickSize: marketRow.tickSize,
    lotSize: marketRow.lotSize,
    minNotional: marketRow.minNotional,
    initialMarginRateWad: riskRow.initialMarginRate,
    maxDeviationBps: (riskRow.maxPriceDeviation * 10_000n) / WAD,
  };
  log("market-params", {
    tickSize: market.tickSize.toString(),
    lotSize: market.lotSize.toString(),
    minNotional: market.minNotional.toString(),
    initialMarginRateWad: market.initialMarginRateWad.toString(),
    maxDeviationBps: market.maxDeviationBps.toString(),
  });

  const maker = new MarketMaker(
    config,
    wallet,
    new MatcherClient(config.matcherHttpUrl),
    new OrderStore(config.ordersFile),
    {
      oracle: new Contract(config.oracleAdapter, oracleAbi, provider),
      ledger: new Contract(config.positionLedger, ledgerAbi, provider),
      vault: new Contract(config.collateralVault, vaultAbi, provider),
    },
    market,
  );

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void maker.shutdown().finally(() => process.exit(0));
    });
  }
  await maker.start();
}

void main().catch((error) => {
  console.error("market-maker failed to start:", error instanceof Error ? error.message : error);
  process.exit(1);
});
