import { describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import type { Database } from "./database.js";
import { Relay, stableMatcherFillKey } from "./relay.js";

const fill = {
  maker: { order: {} as never, orderHash: `0x${"11".repeat(32)}` },
  taker: { order: {} as never, orderHash: `0x${"22".repeat(32)}` },
  price: "60000000000000000000000",
  quantity: "200000000000000",
  matchSequence: 7,
};

describe("relay fill identity", () => {
  it("is deterministic and independent of settlement fee configuration", () => {
    expect(stableMatcherFillKey(fill)).toBe(stableMatcherFillKey(structuredClone(fill)));
    expect(stableMatcherFillKey({ ...fill, matchSequence: 8 })).not.toBe(stableMatcherFillKey(fill));
  });
});

function signedOrder(expiry: number, quantity: string) {
  return {
    account: `0x${"33".repeat(20)}`,
    marketId: `0x${"44".repeat(32)}`,
    quantity,
    limitPrice: "60000000000000000000000",
    nonce: 1,
    expiry,
    maxFeeRate: "1000000000000000",
    reduceOnly: false,
    clientOrderId: `0x${"55".repeat(32)}`,
    signature: `0x${"66".repeat(65)}`,
  };
}

function matchedFill(makerExpiry: number, takerExpiry: number) {
  return {
    ...fill,
    maker: { ...fill.maker, order: signedOrder(makerExpiry, "200000000000000") },
    taker: { ...fill.taker, order: signedOrder(takerExpiry, "-200000000000000") },
  };
}

function testRelay(queries: { sql: string; params: unknown[] }[], settleCalls: unknown[][]) {
  const db = {
    query: (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      return Promise.resolve({ rows: [], rowCount: sql.includes("status='processing'") ? 1 : 0 });
    },
  };
  const relay = new Relay(
    { makerFeeRate: 200_000_000_000_000n, takerFeeRate: 500_000_000_000_000n, relayGasPrice: 21_000_000_000n, relayGasLimit: 500_000n } as Config,
    db as unknown as Database,
  );
  Object.assign(relay, {
    provider: {},
    contract: {
      getFunction: () => (...args: unknown[]) => {
        settleCalls.push(args);
        return Promise.resolve({ hash: `0x${"77".repeat(32)}`, wait: () => Promise.resolve(null) });
      },
    },
  });
  return relay as unknown as { onFill(f: ReturnType<typeof matchedFill>): Promise<void> };
}

describe("relay settlement deadline", () => {
  it("discards fills whose deadline expired instead of submitting", async () => {
    const now = Math.floor(Date.now() / 1000);
    const queries: { sql: string; params: unknown[] }[] = [];
    const settleCalls: unknown[][] = [];
    await testRelay(queries, settleCalls).onFill(matchedFill(now - 10, now + 3_600));
    const discard = queries.find((q) => q.sql.includes("status='discarded'"));
    expect(discard?.params[1]).toContain("deadline");
    expect(discard?.params[1]).toContain("expired");
    expect(queries.some((q) => q.sql.includes("status='processing'"))).toBe(false);
    expect(settleCalls).toHaveLength(0);
  });

  it("still submits fills whose deadline has not passed", async () => {
    const now = Math.floor(Date.now() / 1000);
    const queries: { sql: string; params: unknown[] }[] = [];
    const settleCalls: unknown[][] = [];
    await testRelay(queries, settleCalls).onFill(matchedFill(now + 3_600, now + 7_200));
    expect(queries.some((q) => q.sql.includes("status='discarded'"))).toBe(false);
    expect(settleCalls).toHaveLength(1);
    expect(queries.some((q) => q.sql.includes("status='confirmed'"))).toBe(true);
  });
});
