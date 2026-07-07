import { randomBytes } from "node:crypto";
import { BTC_PERP_MARKET_ID, orderDomain, orderTypes } from "@templars/shared";
import type { Signer } from "ethers";

/** JSON shape the matcher expects: fixed-point values as decimal strings,
 * nonce and expiry as plain numbers (Rust u64). */
export interface WireOrder {
  account: string;
  marketId: string;
  quantity: string;
  limitPrice: string;
  nonce: number;
  expiry: number;
  maxFeeRate: string;
  reduceOnly: boolean;
  clientOrderId: string;
  signature: string;
}

export interface OrderIntent {
  account: string;
  /** Signed base quantity, 1e18 scale; positive buys. */
  quantityWad: bigint;
  priceWad: bigint;
  nonce: number;
  /** Unix seconds. */
  expiry: number;
  maxFeeRate: bigint;
  reduceOnly: boolean;
}

/** Nonces must be unique forever per account in the matcher; monotonic
 * milliseconds survive restarts without persisted state. */
export function nonceAllocator(): () => number {
  let last = 0;
  return () => {
    const now = Date.now();
    last = now > last ? now : last + 1;
    return last;
  };
}

export function freshClientOrderId(): string {
  return `0x${randomBytes(32).toString("hex")}`;
}

export async function signOrder(
  signer: Signer & { signTypedData: Signer["signTypedData"] },
  engineAddress: string,
  intent: OrderIntent,
  clientOrderId: string,
): Promise<WireOrder> {
  const order = {
    account: intent.account,
    marketId: BTC_PERP_MARKET_ID,
    quantity: intent.quantityWad,
    limitPrice: intent.priceWad,
    nonce: BigInt(intent.nonce),
    expiry: BigInt(intent.expiry),
    maxFeeRate: intent.maxFeeRate,
    reduceOnly: intent.reduceOnly,
    clientOrderId,
  };
  const signature = await signer.signTypedData(
    orderDomain(engineAddress as `0x${string}`),
    { Order: [...orderTypes.Order] },
    order,
  );
  return {
    account: order.account,
    marketId: order.marketId,
    quantity: order.quantity.toString(),
    limitPrice: order.limitPrice.toString(),
    nonce: intent.nonce,
    expiry: intent.expiry,
    maxFeeRate: order.maxFeeRate.toString(),
    reduceOnly: order.reduceOnly,
    clientOrderId,
    signature,
  };
}
