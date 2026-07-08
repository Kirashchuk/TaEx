import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { cancelTypes, orderDomain } from "@templars/shared";
import { useAccount, useSignTypedData } from "wagmi";
import { settlementEngineAddress } from "../config";
import {
  cancelOrder,
  cancelTriggerOrder,
  deriveMetrics,
  useAccountFills,
  useAccountInfo,
  useMarketInfo,
  useOpenOrders,
  useTriggerOrders,
  type AccountFillRow,
  type OpenOrderRow,
  type TriggerOrderRow,
} from "../hooks/useExchangeData";

const WAD = 1e18;
const USDC = 1e6;

export function BottomPanel() {
  const { address } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const [tab, setTab] = useState<"positions" | "orders" | "triggers">("positions");
  const [cancelStatus, setCancelStatus] = useState("");
  const queryClient = useQueryClient();
  const market = useMarketInfo();
  const account = useAccountInfo();
  const orders = useOpenOrders();
  const triggers = useTriggerOrders();
  const fills = useAccountFills();
  const metrics = deriveMetrics(account.data, market.data);
  const openOrders = orders.data ?? [];
  const triggerOrders = triggers.data ?? [];
  const hasPosition = Boolean(metrics && metrics.sizeBtc !== 0);

  async function signCancel(clientOrderId: string): Promise<{ timestamp: number; signature: string }> {
    // cancels are owner-authenticated: the matcher verifies this EIP-712 signature
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await signTypedDataAsync({
      domain: orderDomain(settlementEngineAddress),
      types: cancelTypes,
      primaryType: "CancelOrder",
      message: { account: address!, clientOrderId: clientOrderId as `0x${string}`, timestamp: BigInt(timestamp) },
    });
    return { timestamp, signature };
  }

  async function onCancel(order: OpenOrderRow) {
    if (!address) return;
    try {
      setCancelStatus(`Cancelling ${order.clientOrderId.slice(0, 10)}…`);
      const { timestamp, signature } = await signCancel(order.clientOrderId);
      await cancelOrder(address, order.clientOrderId, timestamp, signature);
      setCancelStatus("Order cancelled.");
      await queryClient.invalidateQueries({ queryKey: ["openOrders", address] });
    } catch (error) {
      setCancelStatus(error instanceof Error ? error.message : "Cancel failed");
    }
  }

  async function onCancelTrigger(trigger: TriggerOrderRow) {
    if (!address) return;
    try {
      setCancelStatus(`Cancelling trigger ${trigger.order.clientOrderId.slice(0, 10)}…`);
      const { timestamp, signature } = await signCancel(trigger.order.clientOrderId);
      await cancelTriggerOrder(address, trigger.order.clientOrderId, timestamp, signature);
      setCancelStatus("Trigger cancelled.");
      await queryClient.invalidateQueries({ queryKey: ["triggerOrders", address] });
    } catch (error) {
      setCancelStatus(error instanceof Error ? error.message : "Cancel failed");
    }
  }

  return (
    <section className="bottom-grid">
      <div className="panel positions-panel">
        <div className="tabs">
          <button className={tab === "positions" ? "active" : ""} type="button" onClick={() => setTab("positions")}>
            Positions ({hasPosition ? 1 : 0})
          </button>
          <button className={tab === "orders" ? "active" : ""} type="button" onClick={() => setTab("orders")}>
            Orders ({openOrders.length})
          </button>
          <button className={tab === "triggers" ? "active" : ""} type="button" onClick={() => setTab("triggers")}>
            Trigger orders ({triggerOrders.length})
          </button>
        </div>
        {tab === "triggers" ? (
          <div className="position-table table-scroll">
            <div className="position-row head">
              <span>Market</span><span>Side</span><span>Size (BTC)</span><span>Trigger</span><span>Limit price</span>
              <span>Condition</span><span>Expires</span><span>Order id</span><span />
            </div>
            {!address ? (
              <p className="table-note">Connect a wallet to see your trigger orders.</p>
            ) : triggerOrders.length === 0 ? (
              <p className="table-note">No armed triggers.{cancelStatus ? ` ${cancelStatus}` : ""}</p>
            ) : (
              <>
                {triggerOrders.map((trigger) => (
                  <div className="position-row" key={trigger.order.clientOrderId}>
                    <strong>BTC-PERP</strong>
                    <span className={Number(trigger.order.quantity) > 0 ? "positive" : "negative"}>
                      {Number(trigger.order.quantity) > 0 ? "Buy" : "Sell"}
                    </span>
                    <span>{(Math.abs(Number(trigger.order.quantity)) / WAD).toFixed(4)}</span>
                    <span className="gold">{formatMoney(Number(trigger.triggerPrice) / WAD)}</span>
                    <span>{formatMoney(Number(trigger.order.limitPrice) / WAD)}</span>
                    <span>{trigger.direction === "above" ? "mark ≥ trigger" : "mark ≤ trigger"}</span>
                    <span>{new Date(trigger.order.expiry * 1000).toLocaleTimeString([], { hour12: false })}</span>
                    <span title={trigger.order.clientOrderId}>{trigger.order.clientOrderId.slice(0, 10)}…</span>
                    <button className="cancel-button" type="button" onClick={() => void onCancelTrigger(trigger)}>Cancel</button>
                  </div>
                ))}
                {cancelStatus ? <p className="table-note">{cancelStatus}</p> : null}
              </>
            )}
          </div>
        ) : tab === "positions" ? (
          <div className="position-table table-scroll">
            <div className="position-row head">
              <span>Market</span><span>Side</span><span>Size (BTC)</span><span>Entry price</span><span>Mark price</span>
              <span>Liq. price</span><span>Margin</span><span>Unrealized PnL</span><span>Margin ratio</span>
            </div>
            {!address ? (
              <p className="table-note">Connect a wallet to see your positions.</p>
            ) : hasPosition && metrics ? (
              <div className="position-row">
                <strong>BTC-PERP</strong>
                <span className={metrics.sizeBtc > 0 ? "positive" : "negative"}>{metrics.sizeBtc > 0 ? "Long" : "Short"}</span>
                <span>{Math.abs(metrics.sizeBtc).toFixed(4)}</span>
                <span>{formatMoney(metrics.entryPrice)}</span>
                <span>{formatMoney(metrics.markPrice)}</span>
                <span className="gold">{metrics.liquidationPrice ? formatMoney(metrics.liquidationPrice) : "—"}</span>
                <span>{metrics.marginUsed.toFixed(2)}</span>
                <span className={metrics.unrealizedPnl >= 0 ? "positive" : "negative"}>
                  {metrics.unrealizedPnl >= 0 ? "+" : ""}{metrics.unrealizedPnl.toFixed(2)}
                </span>
                <span className={metrics.marginRatio !== null && metrics.marginRatio > 0.8 ? "negative" : "positive"}>
                  {metrics.marginRatio !== null ? `${(metrics.marginRatio * 100).toFixed(1)}%` : "—"}
                </span>
              </div>
            ) : (
              <p className="table-note">No open position.</p>
            )}
          </div>
        ) : (
          <div className="position-table table-scroll">
            <div className="position-row head">
              <span>Market</span><span>Side</span><span>Remaining</span><span>Order size</span><span>Limit price</span>
              <span>Reduce only</span><span>Expires</span><span>Order id</span><span />
            </div>
            {!address ? (
              <p className="table-note">Connect a wallet to see your open orders.</p>
            ) : openOrders.length === 0 ? (
              <p className="table-note">No open orders.{cancelStatus ? ` ${cancelStatus}` : ""}</p>
            ) : (
              <>
                {openOrders.map((order) => (
                  <div className="position-row" key={order.clientOrderId}>
                    <strong>BTC-PERP</strong>
                    <span className={order.side === "buy" ? "positive" : "negative"}>{order.side === "buy" ? "Buy" : "Sell"}</span>
                    <span>{(Number(order.remaining) / WAD).toFixed(4)}</span>
                    <span>{(Math.abs(Number(order.quantity)) / WAD).toFixed(4)}</span>
                    <span>{formatMoney(Number(order.limitPrice) / WAD)}</span>
                    <span>{order.reduceOnly ? "Yes" : "No"}</span>
                    <span>{new Date(order.expiry * 1000).toLocaleTimeString([], { hour12: false })}</span>
                    <span title={order.clientOrderId}>{order.clientOrderId.slice(0, 10)}…</span>
                    <button className="cancel-button" type="button" onClick={() => void onCancel(order)}>Cancel</button>
                  </div>
                ))}
                {cancelStatus ? <p className="table-note">{cancelStatus}</p> : null}
              </>
            )}
          </div>
        )}
      </div>
      <div className="right-bottom">
        <div className="panel fills-panel">
          <div className="panel-title"><h2>Recent fills</h2></div>
          {!address ? (
            <p className="table-note">Connect a wallet to see your fills.</p>
          ) : (fills.data ?? []).length === 0 ? (
            <p className="table-note">No fills yet.</p>
          ) : (
            (fills.data ?? []).slice(0, 6).map((fill) => <FillLine key={fill.fill_id} fill={fill} account={address} />)
          )}
        </div>
        <div className="panel settlement-panel">
          <div className="panel-title"><h2>Onchain settlements</h2></div>
          {!address ? (
            <p className="table-note">Connect a wallet to see settlement status.</p>
          ) : (fills.data ?? []).length === 0 ? (
            <p className="table-note">No settlements yet.</p>
          ) : (
            (fills.data ?? []).slice(0, 4).map((fill) => (
              <div className="settlement-row" key={fill.fill_id}>
                <span>{fill.settled_at ? new Date(fill.settled_at).toLocaleTimeString([], { hour12: false }) : `#${fill.block_number}`}</span>
                <span>Fill settlement</span>
                <a href={`https://testnet.arcscan.app/tx/${fill.transaction_hash}`} target="_blank" rel="noreferrer">
                  {fill.transaction_hash.slice(0, 6)}…{fill.transaction_hash.slice(-4)}
                </a>
                <strong>{fill.settlement_status ? capitalize(fill.settlement_status) : "Indexed"}</strong>
                <span>{(Number(fill.quantity) / WAD).toFixed(4)} BTC</span>
                <span>Arc Testnet</span>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

function FillLine({ fill, account }: { fill: AccountFillRow; account: string }) {
  const role = fill.taker.toLowerCase() === account.toLowerCase() ? "Taker" : "Maker";
  const fee = Number(role === "Taker" ? fill.taker_fee : fill.maker_fee) / USDC;
  return (
    <div className="fill-table">
      <span>{fill.settled_at ? new Date(fill.settled_at).toLocaleTimeString([], { hour12: false }) : `#${fill.block_number}`}</span>
      <b>BTC-PERP</b>
      <span className={role === "Taker" ? "positive" : "gold"}>{role}</span>
      <span>{formatMoney(Number(fill.price) / WAD)}</span>
      <span>{(Number(fill.quantity) / WAD).toFixed(4)} BTC</span>
      <span>{fee.toFixed(4)} USDC</span>
    </div>
  );
}

function formatMoney(value: number) {
  return value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
