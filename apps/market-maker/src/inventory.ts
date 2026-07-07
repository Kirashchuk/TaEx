const abs = (value: bigint): bigint => (value < 0n ? -value : value);

interface PendingFill {
  deltaLots: bigint;
  seenAt: number;
}

/**
 * Inventory = on-chain position + fills seen on the matcher WS that have not
 * settled yet. When a chain refresh moves the position, the oldest pending
 * fills of the same sign are consumed as "now settled". Pending entries also
 * expire after a TTL: by then the fill either settled (the chain position
 * covers it) or was discarded by the relay (it never will settle).
 */
export class InventoryTracker {
  private chainLots = 0n;
  private pending: PendingFill[] = [];

  constructor(private readonly pendingTtlSec: number = 180) {}

  onFill(deltaLots: bigint, now: number): void {
    if (deltaLots === 0n) return;
    this.pending.push({ deltaLots, seenAt: now });
  }

  onChainRefresh(newChainLots: bigint, now: number): void {
    let delta = newChainLots - this.chainLots;
    this.chainLots = newChainLots;
    while (delta !== 0n && this.pending.length > 0) {
      const head = this.pending[0];
      if (head === undefined || head.deltaLots > 0n !== delta > 0n) break;
      if (abs(head.deltaLots) <= abs(delta)) {
        delta -= head.deltaLots;
        this.pending.shift();
      } else {
        head.deltaLots -= delta;
        delta = 0n;
      }
    }
    this.pending = this.pending.filter((fill) => now - fill.seenAt <= this.pendingTtlSec);
  }

  get lots(): bigint {
    return this.chainLots + this.pending.reduce((sum, fill) => sum + fill.deltaLots, 0n);
  }
}
