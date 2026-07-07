import type { FillRow } from "../types";

export function RecentTrades({ fills }: { fills: FillRow[] }) {
  return (
    <section className="panel trades-panel">
      <div className="panel-title"><h2>Recent trades</h2></div>
      <div className="table-head"><span>Price</span><span>Size</span><span>Time</span></div>
      {fills.length === 0 ? (
        <p className="table-note">No trades yet.</p>
      ) : (
        fills.map((fill) => (
          <div className="trade-row" key={fill.id}>
            <span className={fill.side === "Buy" ? "positive" : "negative"}>
              {fill.price.toLocaleString(undefined, { minimumFractionDigits: 1 })} {fill.side === "Buy" ? "↑" : "↓"}
            </span>
            <span>{fill.quantity.toFixed(3)}</span>
            <span>{fill.time}</span>
          </div>
        ))
      )}
    </section>
  );
}
