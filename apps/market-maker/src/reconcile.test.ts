import { describe, expect, it } from "vitest";
import type { DesiredQuote } from "./quoting.js";
import { reconcile, type OpenOrder } from "./reconcile.js";

const WAD = 10n ** 18n;
const NOW = 1_800_000_000;

function openOrder(overrides: Partial<OpenOrder> = {}): OpenOrder {
  return {
    clientOrderId: "0xabc",
    side: "buy",
    price: 59_880n * WAD,
    lots: 2n,
    remainingLots: 2n,
    expiry: NOW + 600,
    nonce: 1,
    ...overrides,
  };
}

const options = { repriceThresholdBps: 5n, now: NOW, expiryRenewSec: 120 };

describe("reconcile", () => {
  it("keeps orders whose price is within the threshold", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 59_882n * WAD, lots: 2n }];
    const result = reconcile([openOrder()], desired, options);
    expect(result.cancel).toHaveLength(0);
    expect(result.place).toHaveLength(0);
  });

  it("replaces orders that drifted beyond the threshold", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 60_100n * WAD, lots: 2n }];
    const result = reconcile([openOrder()], desired, options);
    expect(result.cancel).toHaveLength(1);
    expect(result.place).toEqual(desired);
  });

  it("renews orders close to expiry even at the same price", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 59_880n * WAD, lots: 2n }];
    const result = reconcile([openOrder({ expiry: NOW + 60 })], desired, options);
    expect(result.cancel).toHaveLength(1);
    expect(result.place).toEqual(desired);
  });

  it("replaces orders eaten below half size", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 59_880n * WAD, lots: 2n }];
    const result = reconcile([openOrder({ remainingLots: 0n })], desired, options);
    expect(result.cancel).toHaveLength(1);
    expect(result.place).toEqual(desired);
  });

  it("cancels orders on sides that are no longer quoted", () => {
    const result = reconcile([openOrder()], [], options);
    expect(result.cancel).toHaveLength(1);
    expect(result.place).toHaveLength(0);
  });

  it("never matches one open order against two desired quotes", () => {
    const desired: DesiredQuote[] = [
      { side: "buy", price: 59_880n * WAD, lots: 2n },
      { side: "buy", price: 59_881n * WAD, lots: 2n },
    ];
    const result = reconcile([openOrder()], desired, { ...options, repriceThresholdBps: 100n });
    expect(result.cancel).toHaveLength(0);
    expect(result.place).toHaveLength(1);
  });
});
