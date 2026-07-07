import { memo } from "react";
import type { BookSnapshot, Level } from "../types";

export const OrderBook = memo(function OrderBook({ book, fallbackMark = 0 }: { book: BookSnapshot; fallbackMark?: number }) {
  const asks = book.asks.slice(0, 8).toReversed();
  const bids = book.bids.slice(0, 8);
  const mark = asks.at(-1)?.price ?? bids[0]?.price ?? fallbackMark;
  const bidTotal = sum(bids);
  const askTotal = sum(asks);
  const depth = bidTotal + askTotal;
  const bidShare = depth > 0 ? (bidTotal / depth) * 100 : 0;
  return (
    <section className="panel book-panel">
      <PanelTitle title="Order book" action="0.5  ⌄" />
      <div className="table-head"><span>Price (USDC)</span><span>Size (BTC)</span><span>Total</span></div>
      <div className="book-rows asks">{asks.length === 0 ? <p className="table-note">No asks</p> : asks.map((level, i) => <BookRow key={`a-${level.price}-${i}`} level={level} side="ask" total={sum(asks.slice(i))} />)}</div>
      <div className="mid-price"><strong>{mark > 0 ? money(mark) : "—"}</strong><span>↓</span><small>{mark > 0 ? money(mark) : "—"} Mark</small></div>
      <div className="book-rows bids">{bids.length === 0 ? <p className="table-note">No bids</p> : bids.map((level, i) => <BookRow key={`b-${level.price}-${i}`} level={level} side="bid" total={sum(bids.slice(0, i + 1))} />)}</div>
      <div className="book-balance">{depth > 0 ? <><span>B <b>{bidShare.toFixed(2)}%</b></span><span><b>{(100 - bidShare).toFixed(2)}%</b> S</span></> : <><span>B <b>—</b></span><span><b>—</b> S</span></>}</div>
    </section>
  );
});

function BookRow({ level, side, total }: { level: Level; side: "ask" | "bid"; total: number }) {
  const width = Math.min(100, level.quantity * 42);
  return <div className={`book-row ${side}`} style={{ "--depth": `${width}%` } as React.CSSProperties}><span>{money(level.price)}</span><span>{level.quantity.toFixed(3)}</span><span>{total.toFixed(3)}</span></div>;
}

function sum(levels: Level[]) { return levels.reduce((total, level) => total + level.quantity, 0); }
function money(value: number) { return value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
function PanelTitle({ title, action }: { title: string; action?: string }) { return <div className="panel-title"><h2>{title}</h2>{action ? <button type="button">{action}</button> : null}</div>; }

