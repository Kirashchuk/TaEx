import { useQuery } from "@tanstack/react-query";
import { useMarketInfo } from "../hooks/useExchangeData";

const benchmarksUrl = import.meta.env.VITE_PYTH_BENCHMARKS_URL ?? "https://benchmarks.pyth.network";
const WAD = 1e18;

interface DayStats {
  changePercent: number;
  high: number;
  low: number;
}

export function MarketStrip({ price, isDemo }: { price: number; isDemo: boolean }) {
  const market = useMarketInfo();
  const day = useQuery({
    queryKey: ["pyth-24h"],
    refetchInterval: 60_000,
    queryFn: async (): Promise<DayStats> => {
      const to = Math.floor(Date.now() / 1000);
      const from = to - 24 * 3_600;
      const response = await fetch(
        `${benchmarksUrl}/v1/shims/tradingview/history?symbol=Crypto.BTC/USD&resolution=60&from=${from}&to=${to}`,
        { signal: AbortSignal.timeout(15_000) },
      );
      if (!response.ok) throw new Error(`Pyth benchmarks returned ${response.status}`);
      const body = (await response.json()) as { s: string; o: number[]; h: number[]; l: number[]; c: number[] };
      const open = body.o[0];
      const close = body.c[body.c.length - 1];
      if (body.s !== "ok" || open === undefined || close === undefined) throw new Error("no data");
      return { changePercent: ((close - open) / open) * 100, high: Math.max(...body.h), low: Math.min(...body.l) };
    },
  });

  const indexPrice = market.data ? Number(market.data.markPrice) / WAD : null;
  const markPrice = price > 0 ? price : indexPrice;
  const openInterestBtc = market.data ? Number(market.data.openInterest) / WAD / 2 : null;
  const change = day.data?.changePercent ?? null;

  const stats: Array<readonly [string, string, string]> = [
    ["Mark price", markPrice !== null ? money(markPrice) : "—", ""],
    ["Index price", indexPrice !== null ? money(indexPrice) : "—", ""],
    ["24h change", change !== null ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "—", change !== null && change < 0 ? "negative" : "positive"],
    ["24h high", day.data ? money(day.data.high) : "—", ""],
    ["24h low", day.data ? money(day.data.low) : "—", ""],
    ["Open interest", openInterestBtc !== null ? `${openInterestBtc.toFixed(4)} BTC` : "—", ""],
    ["Oracle age", market.data ? `${Math.max(0, Math.floor(Date.now() / 1000) - market.data.publishTime)}s` : "—", ""],
    ["Funding / 1h", "—", "gold"],
    ["Next funding", "—", ""],
  ];

  return (
    <section className="market-strip" aria-label="Market summary">
      <div className="market-title"><strong>BTC-PERP</strong><span>{isDemo ? "Matcher offline" : "Live matcher"}</span></div>
      {stats.map(([label, value, tone]) => (
        <div className="market-stat" key={label}>
          <span>{label}</span>
          <strong className={tone}>{value}</strong>
        </div>
      ))}
    </section>
  );
}

function money(value: number) { return value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
