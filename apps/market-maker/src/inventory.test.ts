import { describe, expect, it } from "vitest";
import { InventoryTracker } from "./inventory.js";

const NOW = 1_800_000_000;

describe("InventoryTracker", () => {
  it("adds pending fills to the chain position", () => {
    const tracker = new InventoryTracker();
    tracker.onChainRefresh(4n, NOW);
    tracker.onFill(3n, NOW);
    expect(tracker.lots).toBe(7n);
  });

  it("consumes pending fills once the chain reflects them", () => {
    const tracker = new InventoryTracker();
    tracker.onFill(3n, NOW);
    tracker.onChainRefresh(3n, NOW + 10);
    expect(tracker.lots).toBe(3n);
  });

  it("consumes a pending fill partially on partial settlement", () => {
    const tracker = new InventoryTracker();
    tracker.onFill(5n, NOW);
    tracker.onChainRefresh(2n, NOW + 10);
    expect(tracker.lots).toBe(5n); // 2 settled + 3 still pending
  });

  it("drops pending fills after the TTL", () => {
    const tracker = new InventoryTracker(180);
    tracker.onFill(3n, NOW);
    tracker.onChainRefresh(0n, NOW + 181);
    expect(tracker.lots).toBe(0n);
  });

  it("does not consume pending fills of the opposite sign", () => {
    const tracker = new InventoryTracker();
    tracker.onFill(-2n, NOW);
    // Chain moved up (e.g. an older buy settling), the pending sell stays.
    tracker.onChainRefresh(1n, NOW + 10);
    expect(tracker.lots).toBe(-1n);
  });
});
