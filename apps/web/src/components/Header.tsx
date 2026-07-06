import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { ARC_CHAIN_ID } from "@templars/shared";

export function Header({ marketActive }: { marketActive: boolean }) {
  const { address, chainId, isConnected } = useAccount();
  const { connectors, connect, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const onArc = chainId === ARC_CHAIN_ID;

  return (
    <header className="topbar">
      <div className="brand">
        <img src="/templars-mark.png" alt="" />
        <span>Templars Exchange</span>
      </div>
      <button className="market-select" type="button"><span className="coin">₿</span> BTC-PERP <span>⌄</span></button>
      <button className={`network-select ${onArc ? "" : "warning"}`} type="button" onClick={() => !onArc && switchChain({ chainId: ARC_CHAIN_ID })}>
        <span className="network-dot" /> {onArc ? "Arc Testnet" : "Switch to Arc"}
      </button>
      <div className="topbar-spacer" />
      <span className={marketActive ? "market-state" : "market-state danger"}><span /> {marketActive ? "Market active" : "Market paused"}</span>
      <nav className="quick-links" aria-label="Account actions">
        <a href="#collateral">Deposit</a><a href="#collateral">Withdraw</a>
        <a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Faucet</a>
        <a href="https://testnet.arcscan.app" target="_blank" rel="noreferrer">Arcscan ↗</a>
      </nav>
      {isConnected ? (
        <button className="wallet-button connected" type="button" onClick={() => disconnect()}>
          {address?.slice(0, 6)}…{address?.slice(-4)}
        </button>
      ) : (
        <button className="wallet-button" type="button" disabled={isPending || connectors.length === 0} onClick={() => connectors[0] && connect({ connector: connectors[0] })}>
          {isPending ? "Connecting…" : "Connect wallet"}
        </button>
      )}
    </header>
  );
}

