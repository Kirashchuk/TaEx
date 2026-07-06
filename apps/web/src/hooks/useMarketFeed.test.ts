import { describe, expect, it } from "vitest";
import { fromPrice, fromQuantity, normalizeBook } from "./useMarketFeed";

describe("market feed normalization", () => {
  it("converts matcher WAD values into display units", () => {
    expect(fromPrice(62_846_500_000_000_000_000_000)).toBe(62_846.5);
    expect(fromQuantity(250_000_000_000_000_000)).toBe(0.25);
  });

  it("preserves the matcher best-price ordering and sequence", () => {
    const normalized = normalizeBook({
      asks: [
        { price: 62_846_500_000_000_000_000_000, quantity: 100_000_000_000_000_000 },
        { price: 62_849_000_000_000_000_000_000, quantity: 200_000_000_000_000_000 },
      ],
      bids: [{ price: 62_836_500_000_000_000_000_000, quantity: 300_000_000_000_000_000 }],
      sequence: 7,
    });

    expect(normalized.sequence).toBe(7);
    expect(normalized.asks[0]?.price).toBe(62_846.5);
    expect(normalized.bids[0]?.quantity).toBe(0.3);
  });
});
