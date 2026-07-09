import { useEffect, useMemo, useState } from "react";
import { BTC_PERP_MARKET_ID, orderDomain, orderTypes } from "@templars/shared";
import { parseUnits, stringToHex, keccak256 } from "viem";
import { useAccount, useSignTypedData } from "wagmi";
import { matcherUrl, settlementEngineAddress } from "../config";
import { deriveMetrics, useAccountInfo, useMarketInfo } from "../hooks/useExchangeData";
import { useSessionKey } from "../hooks/useSessionKey";

type OrderKind = "limit" | "market" | "postOnly" | "trigger";

const LOT_BTC = 0.0001;

export function OrderTicket({ markPrice }: { markPrice: number }) {
  const { address, isConnected } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const { active: sessionActive, signerAccount } = useSessionKey(address);
  const account = useAccountInfo();
  const market = useMarketInfo();
  const metrics = deriveMetrics(account.data, market.data);
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
  const [kind, setKind] = useState<OrderKind>("limit");
  const [price, setPrice] = useState(markPrice > 0 ? markPrice.toFixed(1) : "");
  const [priceTouched, setPriceTouched] = useState(false);
  const [triggerPrice, setTriggerPrice] = useState("");
  const [triggerDirection, setTriggerDirection] = useState<"above" | "below">("below");
  const [quantity, setQuantity] = useState("0.0002");
  const [allocation, setAllocation] = useState<number | null>(null);
  // follow the mark price until the trader edits the field
  useEffect(() => {
    if (!priceTouched && markPrice > 0) setPrice(markPrice.toFixed(1));
  }, [markPrice, priceTouched]);
  const [reduceOnly, setReduceOnly] = useState(false);
  const [status, setStatus] = useState("You will be prompted to sign with your Arc wallet.");
  const [pending, setPending] = useState(false);

  const effectivePrice = kind === "market" ? markPrice : Number(price) || 0;
  const orderValue = useMemo(() => effectivePrice * (Number(quantity) || 0), [effectivePrice, quantity]);

  function applyAllocation(percent: number) {
    setAllocation(percent);
    if (!metrics || !market.data || effectivePrice <= 0) return;
    const imr = Number(market.data.initialMarginRate) / 1e18;
    if (imr <= 0) return;
    // max size the initial margin allows at this price, scaled by the chosen percent
    const rawQty = (metrics.collateralUsdc * (percent / 100)) / (imr * effectivePrice);
    const lots = Math.floor(rawQty / LOT_BTC);
    setQuantity((Math.max(0, lots) * LOT_BTC).toFixed(4));
  }

  async function placeOrder() {
    if (!address || !settlementEngineAddress) return setStatus("Connect a wallet and configure the deployment address.");
    // Reject orders the on-chain settlement can never accept: the fill quantity must be a
    // whole lot (0.0001 BTC) and clear the $10 min-notional, or settleFill reverts InvalidFill
    // and the trade never settles. The matcher does not gate these, so guard here.
    const qty = Number(quantity);
    const lots = Math.round(qty / LOT_BTC);
    if (!(qty > 0) || Math.abs(qty - lots * LOT_BTC) > 1e-9) {
      return setStatus(`Quantity must be a multiple of ${LOT_BTC} BTC (1 lot).`);
    }
    const refPrice = kind === "market" ? markPrice : Number(price) || markPrice;
    const notional = qty * refPrice;
    if (refPrice > 0 && notional < 10) {
      const minLots = Math.ceil(10 / (refPrice * LOT_BTC));
      return setStatus(`Order too small: $${notional.toFixed(2)} notional. Minimum is $10 (~${minLots} lots = ${(minLots * LOT_BTC).toFixed(4)} BTC).`);
    }
    try {
      setPending(true);
      const nonce = BigInt(Date.now());
      const clientOrderId = keccak256(stringToHex(crypto.randomUUID()));
      // market orders are IOC with a 1% slippage bound around the mark
      const limitPrice =
        kind === "market"
          ? parseUnits((markPrice * (side === "Buy" ? 1.01 : 0.99)).toFixed(2), 18)
          : parseUnits(price, 18);
      // resting/trigger orders need enough runway to settle; IOC dies immediately anyway
      const expirySeconds = kind === "trigger" ? 24 * 3600 : 300;
      const message = {
        account: address,
        marketId: BTC_PERP_MARKET_ID,
        quantity: (side === "Buy" ? 1n : -1n) * parseUnits(quantity, 18),
        limitPrice,
        nonce,
        expiry: BigInt(Math.floor(Date.now() / 1000) + expirySeconds),
        maxFeeRate: 500_000_000_000_000n,
        reduceOnly,
        clientOrderId,
      };
      // with 1-click trading the ephemeral session key signs silently; otherwise the wallet prompts
      const signature =
        sessionActive && signerAccount
          ? await signerAccount.signTypedData({ domain: orderDomain(settlementEngineAddress), types: orderTypes, primaryType: "Order", message })
          : await signTypedDataAsync({ domain: orderDomain(settlementEngineAddress), types: orderTypes, primaryType: "Order", message });
      const wire = {
        ...message,
        signature,
        timeInForce: kind === "market" ? "ioc" : "gtc",
        postOnly: kind === "postOnly",
      };
      // The matcher types nonce/expiry as u64 (JSON numbers); everything else fixed-point
      // is a decimal string. Both fit in a JS safe integer, so emit them as numbers.
      const serialize = (payload: unknown) =>
        JSON.stringify(payload, (key, value) =>
          typeof value === "bigint"
            ? key === "nonce" || key === "expiry"
              ? Number(value)
              : value.toString()
            : value,
        );
      let response: Response;
      if (kind === "trigger") {
        const trigger = Number(triggerPrice);
        if (!(trigger > 0)) throw new Error("Enter a trigger price");
        response = await fetch(`${matcherUrl}/v1/triggers`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: serialize({ order: wire, triggerPrice: parseUnits(triggerPrice, 18), direction: triggerDirection }),
        });
      } else {
        response = await fetch(`${matcherUrl}/v1/orders`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: serialize(wire),
        });
      }
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Order rejected");
      setStatus(kind === "trigger" ? "Trigger order armed." : "Signed order accepted by the matcher.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Order failed");
    } finally { setPending(false); }
  }

  const kindButton = (value: OrderKind, label: string) => (
    <button
      className={kind === value ? "active" : ""}
      type="button"
      onClick={() => { setKind(value); setStatus(kindHint(value)); }}
    >
      {label}
    </button>
  );

  return (
    <section className="panel order-ticket">
      <div className="panel-title"><h2>Place order</h2></div>
      <div className="side-toggle">
        <button className={side === "Buy" ? "buy active" : "buy"} onClick={() => setSide("Buy")} type="button">Buy</button>
        <button className={side === "Sell" ? "sell active" : "sell"} onClick={() => setSide("Sell")} type="button">Sell</button>
      </div>
      <div className="order-types">
        {kindButton("limit", "Limit")}
        {kindButton("market", "Market")}
        {kindButton("postOnly", "Post only")}
        {kindButton("trigger", "Trigger")}
      </div>
      {kind === "trigger" ? (
        <label>Trigger price (USDC)
          <input value={triggerPrice} onChange={(event) => setTriggerPrice(event.target.value)} inputMode="decimal" placeholder={markPrice > 0 ? markPrice.toFixed(1) : ""} />
        </label>
      ) : null}
      {kind === "trigger" ? (
        <div className="side-toggle trigger-direction">
          <button className={triggerDirection === "below" ? "active" : ""} type="button" onClick={() => setTriggerDirection("below")}>When mark ≤ trigger</button>
          <button className={triggerDirection === "above" ? "active" : ""} type="button" onClick={() => setTriggerDirection("above")}>When mark ≥ trigger</button>
        </div>
      ) : null}
      {kind === "market" ? (
        <label>Est. price (USDC)
          <input value={markPrice > 0 ? markPrice.toFixed(1) : "—"} disabled readOnly />
        </label>
      ) : (
        <label>Limit price (USDC)
          <input value={price} onChange={(event) => { setPriceTouched(true); setPrice(event.target.value); }} inputMode="decimal" />
        </label>
      )}
      <label>Quantity (BTC)
        <input value={quantity} onChange={(event) => { setAllocation(null); setQuantity(event.target.value); }} inputMode="decimal" />
      </label>
      <div className="allocation">
        {[25, 50, 75, 100].map((percent) => (
          <button
            key={percent}
            type="button"
            className={allocation === percent ? "active" : ""}
            disabled={!metrics || effectivePrice <= 0}
            onClick={() => applyAllocation(percent)}
          >
            {percent}%
          </button>
        ))}
      </div>
      <dl className="order-summary">
        <div><dt>Order value</dt><dd>{orderValue.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC</dd></div>
        <div><dt>Est. fees (0.05%)</dt><dd>{(orderValue * 0.0005).toFixed(2)} USDC</dd></div>
        <div><dt>Total</dt><dd>{(orderValue * 1.0005).toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC</dd></div>
      </dl>
      <label className="checkbox">
        <input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} /> Reduce only
      </label>
      <button className={`submit-order ${side.toLowerCase()}`} type="button" disabled={!isConnected || pending} onClick={placeOrder}>
        {pending ? "Signing…" : sessionActive ? (kind === "trigger" ? "Arm trigger (1-click)" : "Place order (1-click)") : kind === "trigger" ? "Arm trigger order" : "Place signed order"}
      </button>
      <p className="form-status" role="status">{status}</p>
    </section>
  );
}

function kindHint(kind: OrderKind): string {
  switch (kind) {
    case "market": return "Market: fills immediately against the book (IOC, 1% slippage bound).";
    case "postOnly": return "Post only: rests in the book or is rejected if it would cross.";
    case "trigger": return "Trigger: signed now, enters the book when the mark crosses your trigger.";
    default: return "You will be prompted to sign with your Arc wallet.";
  }
}
