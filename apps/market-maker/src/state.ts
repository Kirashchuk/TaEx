import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { OpenOrder } from "./reconcile.js";

interface StoredOrder {
  clientOrderId: string;
  side: "buy" | "sell";
  price: string;
  lots: string;
  remainingLots: string;
  expiry: number;
  nonce: number;
}

/** Crash-safe record of our resting orders so a restart can cancel them —
 * the matcher has no endpoint listing an account's open orders. */
export class OrderStore {
  constructor(private readonly path: string) {}

  load(): OpenOrder[] {
    try {
      const stored = JSON.parse(readFileSync(this.path, "utf8")) as StoredOrder[];
      return stored.map((order) => ({
        clientOrderId: order.clientOrderId,
        side: order.side,
        price: BigInt(order.price),
        lots: BigInt(order.lots),
        remainingLots: BigInt(order.remainingLots),
        expiry: order.expiry,
        nonce: order.nonce,
      }));
    } catch {
      return [];
    }
  }

  save(orders: OpenOrder[]): void {
    const stored: StoredOrder[] = orders.map((order) => ({
      clientOrderId: order.clientOrderId,
      side: order.side,
      price: order.price.toString(),
      lots: order.lots.toString(),
      remainingLots: order.remainingLots.toString(),
      expiry: order.expiry,
      nonce: order.nonce,
    }));
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, JSON.stringify(stored, null, 2));
    renameSync(temp, this.path);
  }
}
