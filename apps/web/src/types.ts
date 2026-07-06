export interface Level {
  price: number;
  quantity: number;
}

export interface BookSnapshot {
  bids: Level[];
  asks: Level[];
  sequence: number;
}

export interface FillRow {
  id: string;
  side: "Buy" | "Sell";
  price: number;
  quantity: number;
  time: string;
}

