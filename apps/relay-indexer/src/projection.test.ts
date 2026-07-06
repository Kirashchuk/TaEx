import { describe, expect, it } from "vitest";
import { compareEvents, eventKey, type OrderedEvent } from "./projection.js";

const base = {
  chainId: 5_042_002,
  transactionHash: `0x${"11".repeat(32)}`,
  eventName: "FillSettled",
  args: {},
  address: `0x${"22".repeat(20)}`,
} as const;

describe("projection ordering and idempotency key", () => {
  it("orders by block, transaction, then log", () => {
    const events: OrderedEvent[] = [
      { ...base, blockNumber: 2n, transactionIndex: 0, logIndex: 0 },
      { ...base, blockNumber: 1n, transactionIndex: 1, logIndex: 0 },
      { ...base, blockNumber: 1n, transactionIndex: 0, logIndex: 2 },
    ];
    events.sort(compareEvents);
    expect(events.map((e) => [e.blockNumber, e.transactionIndex, e.logIndex])).toEqual([
      [1n, 0, 2], [1n, 1, 0], [2n, 0, 0],
    ]);
  });

  it("uses chain, tx hash and log index as stable key", () => {
    const event: OrderedEvent = { ...base, blockNumber: 1n, transactionIndex: 0, logIndex: 7 };
    expect(eventKey(event)).toBe(`${base.chainId}:${base.transactionHash}:7`);
  });
});
