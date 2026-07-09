import { useMemo, useState } from "react";
import { fetchAccount, useAllFills, type AccountFillRow } from "../hooks/useExchangeData";

const WAD = 1e18;
const USDC = 1e6;
const EXPLORER_TX = "https://testnet.arcscan.app/tx/";

/** Full exchange-wide trade history (all accounts) with fee breakdown and CSV export. */
export function TradeHistory() {
  const fills = useAllFills();
  const [exporting, setExporting] = useState<null | "trades" | "pnl">(null);
  const [status, setStatus] = useState("");
  const rows = fills.data ?? [];

  const totals = useMemo(() => {
    let volumeBtc = 0;
    let volumeUsdc = 0;
    let fees = 0;
    for (const f of rows) {
      const qty = Number(f.quantity) / WAD;
      const price = Number(f.price) / WAD;
      volumeBtc += qty;
      volumeUsdc += qty * price;
      fees += (Number(f.maker_fee) + Number(f.taker_fee)) / USDC;
    }
    return { volumeBtc, volumeUsdc, fees };
  }, [rows]);

  function exportTrades() {
    if (rows.length === 0) return;
    setExporting("trades");
    try {
      downloadCsv("templars-trades.csv", tradesCsv(rows));
      setStatus(`Exported ${rows.length} trades.`);
    } finally {
      setExporting(null);
    }
  }

  async function exportPnl() {
    if (rows.length === 0) return;
    setExporting("pnl");
    setStatus("Fetching on-chain realized PnL per account…");
    try {
      const csv = await accountsPnlCsv(rows);
      downloadCsv("templars-pnl-by-account.csv", csv);
      setStatus("Exported P&L by account.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "P&L export failed");
    } finally {
      setExporting(null);
    }
  }

  return (
    <section className="panel trade-history">
      <div className="panel-title">
        <h2>Trade history · All accounts ({rows.length})</h2>
        <div className="history-actions">
          <button type="button" onClick={() => void fills.refetch()}>Refresh</button>
          <button type="button" disabled={rows.length === 0 || exporting !== null} onClick={exportTrades}>
            {exporting === "trades" ? "Exporting…" : "Trades CSV"}
          </button>
          <button type="button" disabled={rows.length === 0 || exporting !== null} onClick={() => void exportPnl()}>
            {exporting === "pnl" ? "Exporting…" : "P&L by account CSV"}
          </button>
        </div>
      </div>
      <div className="history-summary">
        <span>Trades <b>{rows.length}</b></span>
        <span>Volume <b>{totals.volumeBtc.toFixed(4)} BTC</b></span>
        <span>Notional <b>{fmtUsd(totals.volumeUsdc)}</b></span>
        <span>Fees <b>{totals.fees.toFixed(4)} USDC</b></span>
        {status ? <span className="history-status">{status}</span> : null}
      </div>
      <div className="table-scroll">
        <div className="history-row head">
          <span>Time</span><span>Price</span><span>Size BTC</span><span>Notional</span>
          <span>Maker</span><span>Taker</span><span>Maker fee</span><span>Taker fee</span>
          <span>Total fee</span><span>Settlement</span><span>Status</span>
        </div>
        {fills.isLoading ? (
          <p className="table-note">Loading trade history…</p>
        ) : fills.isError ? (
          <p className="table-note">Trade history unavailable — is the relay-indexer running?</p>
        ) : rows.length === 0 ? (
          <p className="table-note">No trades settled yet.</p>
        ) : (
          rows.map((f) => <HistoryLine key={f.fill_id} fill={f} />)
        )}
      </div>
    </section>
  );
}

function HistoryLine({ fill }: { fill: AccountFillRow }) {
  const price = Number(fill.price) / WAD;
  const qty = Number(fill.quantity) / WAD;
  const makerFee = Number(fill.maker_fee) / USDC;
  const takerFee = Number(fill.taker_fee) / USDC;
  return (
    <div className="history-row">
      <span>{fill.settled_at ? new Date(fill.settled_at).toLocaleString([], { hour12: false }) : `#${fill.block_number}`}</span>
      <span>{fmtNum(price, 2)}</span>
      <span>{qty.toFixed(4)}</span>
      <span>{fmtNum(qty * price, 2)}</span>
      <span title={fill.maker}>{shortAddr(fill.maker)}</span>
      <span title={fill.taker}>{shortAddr(fill.taker)}</span>
      <span>{makerFee.toFixed(4)}</span>
      <span>{takerFee.toFixed(4)}</span>
      <span>{(makerFee + takerFee).toFixed(4)}</span>
      <a href={`${EXPLORER_TX}${fill.transaction_hash}`} target="_blank" rel="noreferrer">
        {fill.transaction_hash.slice(0, 6)}…{fill.transaction_hash.slice(-4)}
      </a>
      <span className={fill.settlement_status === "confirmed" ? "positive" : "gold"}>
        {fill.settlement_status ? capitalize(fill.settlement_status) : "Indexed"}
      </span>
    </div>
  );
}

function tradesCsv(fills: AccountFillRow[]): string {
  const header = [
    "match_sequence", "settled_at", "market", "price_usdc", "quantity_btc", "notional_usdc",
    "maker", "taker", "maker_fee_usdc", "taker_fee_usdc", "total_fee_usdc",
    "block_number", "settlement_status", "settlement_tx",
  ];
  const rows = fills.map((f) => {
    const price = Number(f.price) / WAD;
    const qty = Number(f.quantity) / WAD;
    const makerFee = Number(f.maker_fee) / USDC;
    const takerFee = Number(f.taker_fee) / USDC;
    return [
      f.match_sequence,
      f.settled_at ?? "",
      "BTC-PERP",
      price.toFixed(2),
      qty.toFixed(8),
      (price * qty).toFixed(6),
      f.maker,
      f.taker,
      makerFee.toFixed(6),
      takerFee.toFixed(6),
      (makerFee + takerFee).toFixed(6),
      f.block_number,
      f.settlement_status ?? "indexed",
      f.transaction_hash,
    ];
  });
  return toCsv(header, rows);
}

interface AccountAgg {
  trades: number;
  volumeBtc: number;
  volumeUsdc: number;
  makerFees: number;
  takerFees: number;
}

async function accountsPnlCsv(fills: AccountFillRow[]): Promise<string> {
  const agg = new Map<string, AccountAgg>();
  const bump = (addr: string): AccountAgg => {
    const key = addr.toLowerCase();
    let entry = agg.get(key);
    if (!entry) { entry = { trades: 0, volumeBtc: 0, volumeUsdc: 0, makerFees: 0, takerFees: 0 }; agg.set(key, entry); }
    return entry;
  };
  for (const f of fills) {
    const price = Number(f.price) / WAD;
    const qty = Number(f.quantity) / WAD;
    const notional = price * qty;
    const maker = bump(f.maker);
    maker.trades += 1; maker.volumeBtc += qty; maker.volumeUsdc += notional; maker.makerFees += Number(f.maker_fee) / USDC;
    const taker = bump(f.taker);
    taker.trades += 1; taker.volumeBtc += qty; taker.volumeUsdc += notional; taker.takerFees += Number(f.taker_fee) / USDC;
  }

  const accounts = [...agg.keys()];
  // Realized PnL and current position are authoritative on-chain values (position_projection).
  const snapshots = await Promise.all(accounts.map((a) => fetchAccount(a).catch(() => null)));

  const header = [
    "account", "trades", "volume_btc", "volume_usdc", "maker_fees_usdc", "taker_fees_usdc",
    "fees_paid_usdc", "realized_pnl_usdc", "current_size_btc", "entry_price_usdc",
  ];
  const rows = accounts.map((account, index) => {
    const a = agg.get(account)!;
    const snapshot = snapshots[index];
    const position = snapshot?.positions.find((p) => Number(p.size) !== 0) ?? snapshot?.positions[0];
    const realizedPnl = snapshot ? sumRealized(snapshot.positions) / USDC : NaN;
    return [
      account,
      a.trades,
      a.volumeBtc.toFixed(8),
      a.volumeUsdc.toFixed(6),
      a.makerFees.toFixed(6),
      a.takerFees.toFixed(6),
      (a.makerFees + a.takerFees).toFixed(6),
      Number.isNaN(realizedPnl) ? "" : realizedPnl.toFixed(6),
      position ? (Number(position.size) / WAD).toFixed(8) : "0",
      position ? (Number(position.entry_price) / WAD).toFixed(2) : "0",
    ];
  });
  return toCsv(header, rows);
}

function sumRealized(positions: { realized_pnl: string }[]): number {
  return positions.reduce((total, p) => total + Number(p.realized_pnl), 0);
}

function toCsv(header: string[], rows: (string | number)[][]): string {
  const escape = (value: string | number) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [header, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
}

function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function fmtNum(value: number, digits: number): string {
  return value.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtUsd(value: number): string {
  return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
