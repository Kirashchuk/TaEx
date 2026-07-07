import { describe, expect, it } from "vitest";
import { clampPostOnly, computeQuotes, type MarketParams, type QuoteParams } from "./quoting.js";

const WAD = 10n ** 18n;
const MID = 60_000n * WAD;

const market: MarketParams = {
  tickSize: 10n ** 16n,
  lotSize: 10n ** 14n,
  minNotional: 10_000_000n,
  initialMarginRateWad: 10n ** 17n,
  maxDeviationBps: 500n,
};

const params: QuoteParams = {
  levels: 2,
  baseSpreadBps: 20n,
  levelSpacingBps: 15n,
  lotsPerLevel: 2n,
  maxInventoryLots: 20n,
  maxSkewBps: 15n,
  utilizationBps: 8_000n,
};

const collateral = 100_000_000n; // 100 USDC

describe("computeQuotes", () => {
  it("builds a symmetric tick-aligned ladder with flat inventory", () => {
    const quotes = computeQuotes(MID, 0n, collateral, market, params);
    const bids = quotes.filter((quote) => quote.side === "buy");
    const asks = quotes.filter((quote) => quote.side === "sell");
    expect(bids).toHaveLength(2);
    expect(asks).toHaveLength(2);
    for (const quote of quotes) {
      expect(quote.price % market.tickSize).toBe(0n);
      expect(quote.lots).toBe(2n);
    }
    expect(bids[0]!.price).toBe(59_880n * WAD);
    expect(asks[0]!.price).toBe(60_120n * WAD);
    expect(bids[1]!.price).toBe(59_790n * WAD);
    expect(asks[1]!.price).toBe(60_210n * WAD);
  });

  it("shifts both sides down when inventory is long", () => {
    const flat = computeQuotes(MID, 0n, collateral, market, params);
    const long = computeQuotes(MID, 10n, collateral, market, params);
    const bestAsk = (quotes: typeof flat) => quotes.find((quote) => quote.side === "sell")!.price;
    const bestBid = (quotes: typeof flat) => quotes.find((quote) => quote.side === "buy")!.price;
    expect(bestAsk(long)).toBeLessThan(bestAsk(flat));
    expect(bestBid(long)).toBeLessThan(bestBid(flat));
  });

  it("stops bidding at the inventory cap but keeps selling", () => {
    const quotes = computeQuotes(MID, 20n, collateral, market, params);
    expect(quotes.filter((quote) => quote.side === "buy")).toHaveLength(0);
    expect(quotes.filter((quote) => quote.side === "sell").length).toBeGreaterThan(0);
  });

  it("returns nothing when collateral cannot carry the minimum notional", () => {
    expect(computeQuotes(MID, 0n, 1_000_000n, market, params)).toHaveLength(0);
  });

  it("bumps level size up to the market minimum notional", () => {
    const quotes = computeQuotes(MID, 0n, collateral, market, { ...params, lotsPerLevel: 1n });
    for (const quote of quotes) {
      expect(quote.lots).toBe(2n); // 1 lot at 60k is ~6 USDC, below the 10 USDC minimum
    }
  });

  it("drops quotes outside the settlement deviation window", () => {
    const wide = { ...params, baseSpreadBps: 600n, levels: 1 };
    expect(computeQuotes(MID, 0n, collateral, market, wide)).toHaveLength(0);
  });

  it("caps total side size by the margin budget", () => {
    // 3 USDC collateral -> budget 2.4 -> notional 24 USDC -> 4 lots at 60k.
    const quotes = computeQuotes(MID, 0n, 3_000_000n, market, { ...params, levels: 3 });
    const buyLots = quotes.filter((q) => q.side === "buy").reduce((sum, q) => sum + q.lots, 0n);
    const sellLots = quotes.filter((q) => q.side === "sell").reduce((sum, q) => sum + q.lots, 0n);
    expect(buyLots).toBeLessThanOrEqual(4n);
    expect(sellLots).toBeLessThanOrEqual(4n);
    expect(buyLots).toBeGreaterThan(0n);
  });
});

describe("clampPostOnly", () => {
  it("keeps passive quotes untouched", () => {
    const quotes = computeQuotes(MID, 0n, collateral, market, params);
    const clamped = clampPostOnly(quotes, 59_900n * WAD, 60_100n * WAD, market.tickSize);
    expect(clamped).toEqual(quotes);
  });

  it("moves a crossing bid just below the foreign ask", () => {
    const quotes = [{ side: "buy" as const, price: 60_050n * WAD, lots: 2n }];
    const clamped = clampPostOnly(quotes, undefined, 60_000n * WAD, market.tickSize);
    expect(clamped[0]!.price).toBe(60_000n * WAD - market.tickSize);
  });

  it("moves a crossing ask just above the foreign bid", () => {
    const quotes = [{ side: "sell" as const, price: 59_950n * WAD, lots: 2n }];
    const clamped = clampPostOnly(quotes, 60_000n * WAD, undefined, market.tickSize);
    expect(clamped[0]!.price).toBe(60_000n * WAD + market.tickSize);
  });

  it("drops an ask that would cross our own bid after clamping", () => {
    const quotes = [
      { side: "buy" as const, price: 60_100n * WAD, lots: 2n },
      { side: "sell" as const, price: 59_900n * WAD, lots: 2n },
    ];
    // Foreign bid at 60_050 pushes our ask to 60_060, below our own 60_100 bid.
    const clamped = clampPostOnly(quotes, 60_050n * WAD, undefined, market.tickSize);
    expect(clamped.filter((quote) => quote.side === "sell")).toHaveLength(0);
    expect(clamped.filter((quote) => quote.side === "buy")).toHaveLength(1);
  });
});
