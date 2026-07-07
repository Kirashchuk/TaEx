import type { DesiredQuote } from "./quoting.js";

export interface OpenOrder {
  clientOrderId: string;
  side: "buy" | "sell";
  price: bigint;
  lots: bigint;
  remainingLots: bigint;
  /** Unix seconds. */
  expiry: number;
  nonce: number;
}

export interface ReconcileOptions {
  /** Keep a resting order when the desired price is within this distance. */
  repriceThresholdBps: bigint;
  /** Unix seconds. */
  now: number;
  /** Replace orders that expire sooner than this — expired quotes still match
   * in the book and produce fills the relay can only discard. */
  expiryRenewSec: number;
}

export interface ReconcileResult {
  cancel: OpenOrder[];
  place: DesiredQuote[];
}

/**
 * Match desired quotes against resting orders; orders survive when close
 * enough in price, not near expiry, and not eaten below half size. Everything
 * else is cancelled, and unmatched quotes are placed. Keeping churn low
 * matters: every place/cancel is a matcher journal record.
 */
export function reconcile(open: OpenOrder[], desired: DesiredQuote[], options: ReconcileOptions): ReconcileResult {
  const unmatched = new Set(open);
  const place: DesiredQuote[] = [];
  for (const quote of desired) {
    let match: OpenOrder | undefined;
    for (const order of unmatched) {
      if (order.side !== quote.side) continue;
      if (order.expiry <= options.now + options.expiryRenewSec) continue;
      if (order.remainingLots * 2n < quote.lots) continue;
      const distance = order.price > quote.price ? order.price - quote.price : quote.price - order.price;
      if (distance * 10_000n > quote.price * options.repriceThresholdBps) continue;
      match = order;
      break;
    }
    if (match) {
      unmatched.delete(match);
    } else {
      place.push(quote);
    }
  }
  return { cancel: [...unmatched], place };
}
