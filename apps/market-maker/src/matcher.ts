import type { WireCancel, WireOrder } from "./orders.js";

export class MatcherRejection extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`matcher ${status}: ${body}`);
  }
}

export interface BookLevel {
  price: number;
  quantity: number;
}

export interface BookSnapshot {
  bids: BookLevel[];
  asks: BookLevel[];
  sequence: number;
}

export class MatcherClient {
  constructor(private readonly baseUrl: string) {}

  /** Returns the fills produced immediately (should be none for passive quotes). */
  async place(order: WireOrder): Promise<unknown[]> {
    const response = await fetch(`${this.baseUrl}/v1/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(order),
    });
    if (!response.ok) throw new MatcherRejection(response.status, await response.text());
    return (await response.json()) as unknown[];
  }

  /** 404 means the order is already gone — success for our purposes. */
  async cancel(account: string, clientOrderId: string, auth: WireCancel): Promise<void> {
    const response = await fetch(`${this.baseUrl}/v1/orders/${account}/${clientOrderId}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(auth),
    });
    if (!response.ok && response.status !== 404) {
      throw new MatcherRejection(response.status, await response.text());
    }
  }

  async book(): Promise<BookSnapshot> {
    const response = await fetch(`${this.baseUrl}/v1/book`);
    if (!response.ok) throw new MatcherRejection(response.status, await response.text());
    return (await response.json()) as BookSnapshot;
  }

  async healthy(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3_000) });
      return response.ok;
    } catch {
      return false;
    }
  }
}
