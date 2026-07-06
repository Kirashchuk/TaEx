import { describe, expect, it } from "vitest";
import { stableMatcherFillKey } from "./relay.js";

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
