import { useEffect, useRef } from "react";
import { CandlestickSeries, ColorType, HistogramSeries, createChart, type UTCTimestamp } from "lightweight-charts";

const candles = Array.from({ length: 72 }, (_, index) => {
  const time = (Math.floor(Date.now() / 1000) - (72 - index) * 900) as UTCTimestamp;
  const wave = Math.sin(index / 4) * 95 + Math.sin(index / 11) * 180;
  const open = 62_450 + wave + index * 5.2;
  const close = open + Math.sin(index * 1.7) * 52;
  return { time, open, high: Math.max(open, close) + 34, low: Math.min(open, close) - 38, close };
});

export default function PriceChart() {
  const ref = useRef<HTMLDivElement>(null);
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
    const series = chart.addSeries(CandlestickSeries, { upColor: "#26c987", downColor: "#f05d64", borderVisible: false, wickUpColor: "#26c987", wickDownColor: "#f05d64" });
    series.setData(candles);
    const volume = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "" });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volume.setData(candles.map((candle, index) => ({ time: candle.time, value: 40 + (index * 17) % 120, color: candle.close >= candle.open ? "#1f7d5c88" : "#8a3d4788" })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, []);
  return <section className="panel chart-panel"><div className="chart-toolbar"><h2>Chart</h2><span>1m</span><span>5m</span><button type="button" className="active">15m</button><span>1h</span><span>4h</span><span>D</span><i /> <span>Indicators</span></div><div className="chart-symbol"><strong>BTC-PERP · 15</strong><span>Arc Testnet</span></div><div ref={ref} className="chart-canvas" /></section>;
}

