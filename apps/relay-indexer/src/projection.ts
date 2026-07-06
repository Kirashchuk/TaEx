import type { Address, Hex } from "viem";

export interface OrderedEvent {
  chainId: number;
  transactionHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  transactionIndex: number;
  eventName: string;
  args: Record<string, unknown>;
  address: Address;
}

export function compareEvents(a: OrderedEvent, b: OrderedEvent): number {
  if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
  if (a.transactionIndex !== b.transactionIndex) return a.transactionIndex - b.transactionIndex;
  return a.logIndex - b.logIndex;
}

export function eventKey(event: OrderedEvent): string {
  return `${event.chainId}:${event.transactionHash.toLowerCase()}:${event.logIndex}`;
}

