export function MarketStrip({ price, isDemo }: { price: number; isDemo: boolean }) {
  const stats: Array<readonly [string, string]> = [
    ["Mark price", money(price)], ["Index price", money(price - 28.6)], ["24h change", "+1.37%"],
    ["24h high", "63,102.0"], ["24h low", "61,245.0"], ["24h volume", "12,845 BTC"],
    ["Open interest", "8.72 BTC"], ["Funding / 1h", "+0.0100%"], ["Next funding", "00:42:18"],
  ];
  return (
    <section className="market-strip" aria-label="Market summary">
      <div className="market-title"><strong>BTC-PERP</strong><span>{isDemo ? "Demo data" : "Live matcher"}</span></div>
      {stats.map(([label, value]) => <div className="market-stat" key={label}><span>{label}</span><strong className={label.includes("change") ? "positive" : label.includes("Funding") ? "gold" : ""}>{value}</strong></div>)}
    </section>
  );
}

function money(value: number) { return value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
