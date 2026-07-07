import { describe, expect, it } from "vitest";
import { deriveMetrics, type AccountInfo, type MarketInfo } from "./useExchangeData";

const MARKET_ID = "0x4254432d50455250000000000000000000000000000000000000000000000000";

function market(markPrice: number): MarketInfo {
  return {
    marketId: MARKET_ID,
    markPrice: BigInt(Math.round(markPrice * 1e6) + "000000000000").toString(),
    publishTime: 1_783_000_000,
    initialMarginRate: "100000000000000000", // 10%
    maintenanceMarginRate: "60000000000000000", // 6%
    openInterest: "0",
  };
}

function account(collateralUsdc: number, sizeBtc: number, entryPrice: number): AccountInfo {
  return {
    address: "0x0000000000000000000000000000000000000001",
    collateral: String(Math.round(collateralUsdc * 1e6)),
    positions: [
      {
        account: "0x0000000000000000000000000000000000000001",
        market_id: MARKET_ID,
        size: BigInt(Math.round(sizeBtc * 1e6)) * 1_000_000_000_000n + "" ,
        entry_price: BigInt(Math.round(entryPrice * 1e6) + "000000000000").toString(),
        realized_pnl: "0",
        last_funding_payment: "0",
      },
    ],
  };
}

describe("deriveMetrics", () => {
  it("computes PnL, margins, and long liquidation price", () => {
    // long 0.001 BTC from 60k, mark 63k, 10 USDC collateral
    const metrics = deriveMetrics(account(10, 0.001, 60_000), market(63_000));
    expect(metrics).not.toBeNull();
    expect(metrics!.sizeBtc).toBeCloseTo(0.001, 9);
    expect(metrics!.unrealizedPnl).toBeCloseTo(3, 6); // 0.001 * 3000
    expect(metrics!.equity).toBeCloseTo(13, 6);
    expect(metrics!.marginUsed).toBeCloseTo(6.3, 6); // 63 notional * 10%
    expect(metrics!.maintenanceMargin).toBeCloseTo(3.78, 6); // 63 * 6%
    expect(metrics!.marginRatio).toBeCloseTo(3.78 / 13, 6);
    // liq: (60000*0.001 - 10) / (0.001 * 0.94) = 50 / 0.00094
    expect(metrics!.liquidationPrice).toBeCloseTo(50 / 0.00094, 3);
  });

  it("computes short liquidation price above entry", () => {
    const metrics = deriveMetrics(account(10, -0.001, 60_000), market(60_000));
    // liq: (10 + 0.001*60000) / (0.001 * 1.06) = 70 / 0.00106
    expect(metrics!.liquidationPrice).toBeCloseTo(70 / 0.00106, 3);
    expect(metrics!.liquidationPrice!).toBeGreaterThan(60_000);
  });

  it("reports no liquidation price for a fully backed long", () => {
    // collateral exceeds entry notional: cannot be liquidated by price alone
    const metrics = deriveMetrics(account(100, 0.001, 60_000), market(60_000));
    expect(metrics!.liquidationPrice).toBeNull();
  });

  it("handles a flat account", () => {
    const metrics = deriveMetrics(account(25, 0, 0), market(60_000));
    expect(metrics!.sizeBtc).toBe(0);
    expect(metrics!.marginRatio).toBeNull();
    expect(metrics!.liquidationPrice).toBeNull();
    expect(metrics!.equity).toBeCloseTo(25, 6);
  });
});
