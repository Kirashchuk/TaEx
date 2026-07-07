export const BPS = 10_000n;
export const WAD = 10n ** 18n;
export const NOTIONAL_SCALE = 10n ** 30n;

export interface MarketParams {
  tickSize: bigint;
  lotSize: bigint;
  /** 1e6 USDC units. */
  minNotional: bigint;
  initialMarginRateWad: bigint;
  /** Fills further than this from the oracle mark revert at settlement. */
  maxDeviationBps: bigint;
}

export interface QuoteParams {
  levels: number;
  baseSpreadBps: bigint;
  levelSpacingBps: bigint;
  lotsPerLevel: bigint;
  maxInventoryLots: bigint;
  maxSkewBps: bigint;
  /** Fraction of exchange collateral usable as worst-case margin. */
  utilizationBps: bigint;
}

export interface DesiredQuote {
  side: "buy" | "sell";
  price: bigint;
  lots: bigint;
}

const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const floorToTick = (price: bigint, tick: bigint): bigint => price - (price % tick);
const ceilToTick = (price: bigint, tick: bigint): bigint => {
  const rest = price % tick;
  return rest === 0n ? price : price + tick - rest;
};

function withinDeviation(price: bigint, midWad: bigint, maxDeviationBps: bigint): boolean {
  const diff = price > midWad ? price - midWad : midWad - price;
  return diff * BPS <= midWad * maxDeviationBps;
}

/**
 * Ladder of passive quotes around the oracle mid. Long inventory shifts the
 * effective mid down (asks tighten, bids back off) and vice versa. Each side
 * is capped by the inventory limit and by the margin budget so that even if
 * every quote on one side fills, the resulting position stays within
 * collateral × utilization at the initial margin rate — the matcher's risk
 * gate ignores open orders, so this is the only thing preventing
 * settlement-time InsufficientMargin reverts.
 */
export function computeQuotes(
  midWad: bigint,
  inventoryLots: bigint,
  collateralUsdc: bigint,
  market: MarketParams,
  params: QuoteParams,
): DesiredQuote[] {
  if (midWad <= 0n || collateralUsdc <= 0n || params.levels <= 0 || params.maxInventoryLots <= 0n) return [];

  const cappedInventory = max(-params.maxInventoryLots, min(params.maxInventoryLots, inventoryLots));
  const skewBps = -(cappedInventory * params.maxSkewBps) / params.maxInventoryLots;
  const effectiveMid = midWad + (midWad * skewBps) / BPS;

  const budgetUsdc = (collateralUsdc * params.utilizationBps) / BPS;
  const budgetNotional = (budgetUsdc * WAD) / market.initialMarginRateWad;
  const budgetLots = (budgetNotional * NOTIONAL_SCALE) / (market.lotSize * midWad);

  let buyCapacity = max(0n, min(budgetLots - inventoryLots, params.maxInventoryLots - inventoryLots));
  let sellCapacity = max(0n, min(budgetLots + inventoryLots, params.maxInventoryLots + inventoryLots));

  const quotes: DesiredQuote[] = [];
  for (let level = 0; level < params.levels; level++) {
    const offsetBps = params.baseSpreadBps + BigInt(level) * params.levelSpacingBps;
    const bid = floorToTick((effectiveMid * (BPS - offsetBps)) / BPS, market.tickSize);
    const ask = ceilToTick((effectiveMid * (BPS + offsetBps)) / BPS, market.tickSize);

    if (bid > 0n && withinDeviation(bid, midWad, market.maxDeviationBps)) {
      const lots = sizeLevel(bid, buyCapacity, market, params);
      if (lots > 0n) {
        quotes.push({ side: "buy", price: bid, lots });
        buyCapacity -= lots;
      }
    }
    if (withinDeviation(ask, midWad, market.maxDeviationBps)) {
      const lots = sizeLevel(ask, sellCapacity, market, params);
      if (lots > 0n) {
        quotes.push({ side: "sell", price: ask, lots });
        sellCapacity -= lots;
      }
    }
  }
  return quotes;
}

/** Level size bumped up to the market minimum notional, dropped if capacity cannot carry it. */
function sizeLevel(price: bigint, capacity: bigint, market: MarketParams, params: QuoteParams): bigint {
  if (capacity <= 0n) return 0n;
  const minLots = ceilDiv(market.minNotional * NOTIONAL_SCALE, market.lotSize * price);
  const lots = max(params.lotsPerLevel, minLots);
  return lots <= capacity ? lots : 0n;
}

/**
 * Clamp quotes so they never cross the live book (we are a maker, never a
 * taker): bids stay below the best foreign ask, asks above the best foreign
 * bid. Quotes that cannot be clamped without crossing our own opposite side
 * are dropped.
 */
export function clampPostOnly(
  quotes: DesiredQuote[],
  bestForeignBid: bigint | undefined,
  bestForeignAsk: bigint | undefined,
  tickSize: bigint,
): DesiredQuote[] {
  const clamped: DesiredQuote[] = [];
  for (const quote of quotes) {
    let price = quote.price;
    if (quote.side === "buy" && bestForeignAsk !== undefined && price >= bestForeignAsk) {
      price = bestForeignAsk - tickSize;
    }
    if (quote.side === "sell" && bestForeignBid !== undefined && price <= bestForeignBid) {
      price = bestForeignBid + tickSize;
    }
    if (price <= 0n) continue;
    clamped.push(price === quote.price ? quote : { ...quote, price });
  }
  const bestOwnBid = clamped.filter((q) => q.side === "buy").reduce((acc, q) => max(acc, q.price), 0n);
  return clamped.filter((q) => q.side === "buy" || q.price > bestOwnBid);
}
