import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";

const benchmarksUrl = import.meta.env.VITE_PYTH_BENCHMARKS_URL ?? "https://benchmarks.pyth.network";

const RESOLUTIONS = [
  { label: "1m", value: "1", seconds: 60 },
  { label: "5m", value: "5", seconds: 300 },
  { label: "15m", value: "15", seconds: 900 },
  { label: "1h", value: "60", seconds: 3_600 },
  { label: "4h", value: "240", seconds: 14_400 },
  { label: "D", value: "1D", seconds: 86_400 },
] as const;

interface HistoryResponse {
  s: string;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
}

export default function PriceChart() {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const [resolution, setResolution] = useState<(typeof RESOLUTIONS)[number]>(RESOLUTIONS[2]);

  const history = useQuery({
    queryKey: ["pyth-history", resolution.value],
    refetchInterval: 30_000,
    queryFn: async (): Promise<HistoryResponse> => {
      const to = Math.floor(Date.now() / 1000);
      const from = to - resolution.seconds * 200;
      const url = `${benchmarksUrl}/v1/shims/tradingview/history?symbol=Crypto.BTC/USD&resolution=${resolution.value}&from=${from}&to=${to}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`Pyth benchmarks returned ${response.status}`);
      const body = (await response.json()) as HistoryResponse;
      if (body.s !== "ok") throw new Error("Pyth benchmarks returned no data");
      return body;
    },
  });

  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#09111a" }, textColor: "#718095", fontFamily: "IBM Plex Mono, monospace", fontSize: 10 },
      grid: { vertLines: { color: "#132131" }, horzLines: { color: "#132131" } },
      rightPriceScale: { borderColor: "#26374b" },
      timeScale: { borderColor: "#26374b", timeVisible: true },
      crosshair: { vertLine: { color: "#8255d8" }, horzLine: { color: "#8255d8" } },
    });
    candleRef.current = chart.addSeries(CandlestickSeries, { upColor: "#26c987", downColor: "#f05d64", borderVisible: false, wickUpColor: "#26c987", wickDownColor: "#f05d64" });
    volumeRef.current = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "" });
    volumeRef.current.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
    };
  }, []);

  useEffect(() => {
    const data = history.data;
    if (!data || !candleRef.current || !volumeRef.current) return;
    const candles = data.t.map((time, index) => ({
      time: time as UTCTimestamp,
      open: data.o[index] ?? 0,
      high: data.h[index] ?? 0,
      low: data.l[index] ?? 0,
      close: data.c[index] ?? 0,
    }));
    candleRef.current.setData(candles);
    volumeRef.current.setData(
      data.t.map((time, index) => ({
        time: time as UTCTimestamp,
        value: data.v[index] ?? 0,
        color: (data.c[index] ?? 0) >= (data.o[index] ?? 0) ? "#1f7d5c88" : "#8a3d4788",
      })),
    );
    chartRef.current?.timeScale().fitContent();
  }, [history.data]);

  return (
    <section className="panel chart-panel">
      <div className="chart-toolbar">
        <h2>Chart</h2>
        {RESOLUTIONS.map((option) =>
          option.value === resolution.value ? (
            <button key={option.value} type="button" className="active">{option.label}</button>
          ) : (
            <button key={option.value} type="button" className="ghost" onClick={() => setResolution(option)}>{option.label}</button>
          ),
        )}
        <i />
        <span>{history.isError ? "History unavailable" : "Pyth · BTC/USD"}</span>
      </div>
      <div className="chart-symbol"><strong>BTC-PERP · {resolution.label}</strong><span>Arc Testnet</span></div>
      <div ref={ref} className="chart-canvas" />
    </section>
  );
}
