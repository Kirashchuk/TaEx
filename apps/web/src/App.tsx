import { lazy, Suspense } from "react";
import { Header } from "./components/Header";
import { MarketStrip } from "./components/MarketStrip";
import { OrderBook } from "./components/OrderBook";
import { RecentTrades } from "./components/RecentTrades";
import { OrderTicket } from "./components/OrderTicket";
import { SessionKeyPanel } from "./components/SessionKeyPanel";
import { BottomPanel } from "./components/BottomPanel";
import { TradeHistory } from "./components/TradeHistory";
import { useMarketFeed } from "./hooks/useMarketFeed";
import { useMarketInfo } from "./hooks/useExchangeData";

const PriceChart = lazy(() => import("./components/PriceChart"));
const AccountRisk = lazy(() => import("./components/AccountRisk").then((module) => ({ default: module.AccountRisk })));

export function App() {
  const { book, fills, connected, isDemo } = useMarketFeed();
  const market = useMarketInfo();
  const oraclePrice = market.data ? Number(market.data.markPrice) / 1e18 : 0;
  const markPrice = book.asks[0]?.price ?? book.bids[0]?.price ?? oraclePrice;
  return <div className="app-shell"><Header marketActive /><MarketStrip price={markPrice} isDemo={isDemo} /><main className="trading-grid"><OrderBook book={book} fallbackMark={oraclePrice} /><Suspense fallback={<section className="panel chart-panel chart-loading">Loading market chart…</section>}><PriceChart /></Suspense><RecentTrades fills={fills} /><aside className="order-rail"><OrderTicket markPrice={markPrice} /><SessionKeyPanel /><Suspense fallback={<section className="panel collateral-panel" />}><AccountRisk /></Suspense></aside></main><BottomPanel /><TradeHistory /><footer><span className={connected ? "online" : "offline"}>{connected ? "Matcher stream connected" : "Matcher offline"}</span><span>Arc Testnet only · No real funds</span></footer></div>;
}
