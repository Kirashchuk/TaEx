import type { FillRow } from "../types";

const fallback: FillRow[] = Array.from({ length: 14 }, (_, index) => ({ id: String(index), side: index % 3 === 0 ? "Sell" : "Buy", price: 62_842.5 - ((index * 7) % 11) * 0.5, quantity: 0.05 + ((index * 13) % 40) / 100, time: `18:45:${String(22 - index).padStart(2, "0")}` }));

export function RecentTrades({ fills }: { fills: FillRow[] }) {
  const rows = fills.length ? fills : fallback;
  return <section className="panel trades-panel"><div className="panel-title"><h2>Recent trades {fills.length ? "" : "· Demo"}</h2></div><div className="table-head"><span>Price</span><span>Size</span><span>Time</span></div>{rows.map((fill) => <div className="trade-row" key={fill.id}><span className={fill.side === "Buy" ? "positive" : "negative"}>{fill.price.toLocaleString(undefined, { minimumFractionDigits: 1 })} {fill.side === "Buy" ? "↑" : "↓"}</span><span>{fill.quantity.toFixed(3)}</span><span>{fill.time}</span></div>)}</section>;
}
