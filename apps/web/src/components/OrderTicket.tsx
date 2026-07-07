import { useEffect, useMemo, useState } from "react";
import { BTC_PERP_MARKET_ID, orderDomain, orderTypes } from "@templars/shared";
import { parseUnits, stringToHex, keccak256 } from "viem";
import { useAccount, useSignTypedData } from "wagmi";
import { matcherUrl, settlementEngineAddress } from "../config";

export function OrderTicket({ markPrice }: { markPrice: number }) {
  const { address, isConnected } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
  const [price, setPrice] = useState(markPrice > 0 ? markPrice.toFixed(1) : "");
  const [priceTouched, setPriceTouched] = useState(false);
  const [quantity, setQuantity] = useState("0.100");
  // follow the mark price until the trader edits the field
  useEffect(() => {
    if (!priceTouched && markPrice > 0) setPrice(markPrice.toFixed(1));
  }, [markPrice, priceTouched]);
  const [reduceOnly, setReduceOnly] = useState(false);
  const [status, setStatus] = useState("You will be prompted to sign with your Arc wallet.");
  const [pending, setPending] = useState(false);
  const orderValue = useMemo(() => (Number(price) || 0) * (Number(quantity) || 0), [price, quantity]);

  async function placeOrder() {
    if (!address || !settlementEngineAddress) return setStatus("Connect a wallet and configure the deployment address.");
    try {
      setPending(true);
      const nonce = BigInt(Date.now());
      const clientOrderId = keccak256(stringToHex(crypto.randomUUID()));
      const message = {
        account: address,
        marketId: BTC_PERP_MARKET_ID,
        quantity: (side === "Buy" ? 1n : -1n) * parseUnits(quantity, 18),
        limitPrice: parseUnits(price, 18),
        nonce,
        expiry: BigInt(Math.floor(Date.now() / 1000) + 300),
        maxFeeRate: 500_000_000_000_000n,
        reduceOnly,
        clientOrderId,
      };
      const signature = await signTypedDataAsync({ domain: orderDomain(settlementEngineAddress), types: orderTypes, primaryType: "Order", message });
      const response = await fetch(`${matcherUrl}/v1/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...message, signature }, (_, value) => typeof value === "bigint" ? value.toString() : value) });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Order rejected");
      setStatus("Signed order accepted by the matcher.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Order failed");
    } finally { setPending(false); }
  }

  return <section className="panel order-ticket"><div className="panel-title"><h2>Place order</h2></div><div className="side-toggle"><button className={side === "Buy" ? "buy active" : "buy"} onClick={() => setSide("Buy")} type="button">Buy</button><button className={side === "Sell" ? "sell active" : "sell"} onClick={() => setSide("Sell")} type="button">Sell</button></div><div className="order-types"><button className="active" type="button">Limit</button><button disabled type="button">Market</button><button disabled type="button">Post only</button></div><label>Limit price (USDC)<input value={price} onChange={(event) => { setPriceTouched(true); setPrice(event.target.value); }} inputMode="decimal" /></label><label>Quantity (BTC)<input value={quantity} onChange={(event) => setQuantity(event.target.value)} inputMode="decimal" /></label><div className="allocation"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div><dl className="order-summary"><div><dt>Order value</dt><dd>{orderValue.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC</dd></div><div><dt>Est. fees (0.05%)</dt><dd>{(orderValue * 0.0005).toFixed(2)} USDC</dd></div><div><dt>Total</dt><dd>{(orderValue * 1.0005).toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC</dd></div></dl><label className="checkbox"><input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} /> Reduce only</label><button className={`submit-order ${side.toLowerCase()}`} type="button" disabled={!isConnected || pending} onClick={placeOrder}>{pending ? "Signing…" : "Place signed order"}</button><p className="form-status" role="status">{status}</p></section>;
}
