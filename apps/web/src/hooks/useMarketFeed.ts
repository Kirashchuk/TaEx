import { useEffect, useState, startTransition } from "react";
import { matcherUrl, matcherWsUrl } from "../config";
import type { BookSnapshot, FillRow } from "../types";

const demoBook: BookSnapshot = {
  asks: Array.from({ length: 8 }, (_, index) => ({ price: 62_846.5 + index * 2.5, quantity: 0.42 + index * 0.137 })),
  bids: Array.from({ length: 8 }, (_, index) => ({ price: 62_836.5 - index * 2.5, quantity: 0.38 + index * 0.151 })),
  sequence: 0,
};

export function useMarketFeed() {
  const [book, setBook] = useState<BookSnapshot>(demoBook);
  const [fills, setFills] = useState<FillRow[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${matcherUrl}/v1/book`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("matcher unavailable"))))
      .then((data: BookSnapshot) => startTransition(() => setBook(normalizeBook(data))))
      .catch(() => undefined);

    let socket: WebSocket | undefined;
    let retry: number | undefined;
    const connect = () => {
      socket = new WebSocket(matcherWsUrl);
      socket.onopen = () => setConnected(true);
      socket.onmessage = (message) => {
        const event = JSON.parse(String(message.data)) as { type: string; data: unknown };
        if (event.type === "book") startTransition(() => setBook(normalizeBook(event.data as BookSnapshot)));
        if (event.type === "fill") {
          const value = event.data as { price: number; quantity: number; taker: { order: { quantity: number } } };
          const row: FillRow = {
            id: crypto.randomUUID(),
            side: Number(value.taker.order.quantity) > 0 ? "Buy" : "Sell",
            price: fromPrice(value.price),
            quantity: fromQuantity(value.quantity),
            time: new Date().toLocaleTimeString([], { hour12: false }),
          };
          setFills((current) => [row, ...current].slice(0, 14));
        }
      };
      socket.onclose = () => {
        setConnected(false);
        retry = window.setTimeout(connect, 1_500);
      };
    };
    connect();
    return () => {
      controller.abort();
      if (retry) window.clearTimeout(retry);
      socket?.close();
    };
  }, []);

  return { book, fills, connected, isDemo: book.sequence === 0 };
}

export function normalizeBook(book: BookSnapshot): BookSnapshot {
  return {
    sequence: Number(book.sequence),
    bids: book.bids.map((level) => ({ price: fromPrice(level.price), quantity: fromQuantity(level.quantity) })),
    asks: book.asks.map((level) => ({ price: fromPrice(level.price), quantity: fromQuantity(level.quantity) })),
  };
}

export function fromPrice(value: number): number {
  const numeric = Number(value);
  return numeric > 1e12 ? numeric / 1e18 : numeric;
}

export function fromQuantity(value: number): number {
  const numeric = Number(value);
  return numeric > 1e12 ? numeric / 1e18 : numeric;
}
