import { useQuery } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import { matcherUrl, relayUrl } from "../config";

export interface MarketInfo {
  marketId: string;
  markPrice: string;
  publishTime: number;
  initialMarginRate: string;
  maintenanceMarginRate: string;
  openInterest: string;
}

export interface PositionRow {
  account: string;
  market_id: string;
  size: string;
  entry_price: string;
  realized_pnl: string;
  last_funding_payment: string;
}

export interface AccountInfo {
  address: string;
  collateral: string;
  positions: PositionRow[];
}

export interface OpenOrderRow {
  clientOrderId: string;
  side: "buy" | "sell";
  quantity: string;
  remaining: string;
  limitPrice: string;
  expiry: number;
  reduceOnly: boolean;
  receivedSequence: number;
}

export interface AccountFillRow {
  fill_id: string;
  market_id: string;
  maker: string;
  taker: string;
  price: string;
  quantity: string;
  maker_fee: string;
  taker_fee: string;
  match_sequence: string;
  transaction_hash: string;
  block_number: string;
  settlement_status: string | null;
  settled_at: string | null;
}

const WAD = 1e18;
const USDC = 1e6;

export function useMarketInfo() {
  return useQuery({
    queryKey: ["market"],
    refetchInterval: 5_000,
    queryFn: async (): Promise<MarketInfo> => {
      const response = await fetch(`${relayUrl}/v1/market`);
      if (!response.ok) throw new Error("market info unavailable");
      return response.json() as Promise<MarketInfo>;
    },
  });
}

export function useAccountInfo() {
  const { address } = useAccount();
  return useQuery({
    queryKey: ["account", address],
    enabled: Boolean(address),
    refetchInterval: 5_000,
    queryFn: async (): Promise<AccountInfo> => {
      const response = await fetch(`${relayUrl}/v1/accounts/${address}`);
      if (!response.ok) throw new Error("account unavailable");
      return response.json() as Promise<AccountInfo>;
    },
  });
}

export function useOpenOrders() {
  const { address } = useAccount();
  return useQuery({
    queryKey: ["openOrders", address],
    enabled: Boolean(address),
    refetchInterval: 3_000,
    queryFn: async (): Promise<OpenOrderRow[]> => {
      const response = await fetch(`${matcherUrl}/v1/orders/${address}`);
      if (!response.ok) throw new Error("orders unavailable");
      return response.json() as Promise<OpenOrderRow[]>;
    },
  });
}

export interface TriggerOrderRow {
  order: {
    account: string;
    quantity: string;
    limitPrice: string;
    expiry: number;
    reduceOnly: boolean;
    clientOrderId: string;
  };
  triggerPrice: string;
  direction: "above" | "below";
}

export function useTriggerOrders() {
  const { address } = useAccount();
  return useQuery({
    queryKey: ["triggerOrders", address],
    enabled: Boolean(address),
    refetchInterval: 5_000,
    queryFn: async (): Promise<TriggerOrderRow[]> => {
      const response = await fetch(`${matcherUrl}/v1/triggers/${address}`);
      if (!response.ok) throw new Error("trigger orders unavailable");
      return response.json() as Promise<TriggerOrderRow[]>;
    },
  });
}

export async function cancelTriggerOrder(
  account: string,
  clientOrderId: string,
  timestamp: number,
  signature: string,
): Promise<void> {
  const response = await fetch(`${matcherUrl}/v1/triggers/${account}/${clientOrderId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ timestamp, signature }),
  });
  if (!response.ok && response.status !== 404) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `cancel failed (${response.status})`);
  }
}

export function useAccountFills() {
  const { address } = useAccount();
  return useQuery({
    queryKey: ["accountFills", address],
    enabled: Boolean(address),
    refetchInterval: 10_000,
    queryFn: async (): Promise<AccountFillRow[]> => {
      const response = await fetch(`${relayUrl}/v1/fills?account=${address}`);
      if (!response.ok) throw new Error("fills unavailable");
      return response.json() as Promise<AccountFillRow[]>;
    },
  });
}

/** Every settled fill on the exchange, newest first — not filtered by wallet. */
export function useAllFills() {
  return useQuery({
    queryKey: ["allFills"],
    refetchInterval: 15_000,
    queryFn: async (): Promise<AccountFillRow[]> => {
      const response = await fetch(`${relayUrl}/v1/fills`);
      if (!response.ok) throw new Error("fills unavailable");
      return response.json() as Promise<AccountFillRow[]>;
    },
  });
}

/** On-chain account snapshot used to attach authoritative realized PnL to the trade export. */
export async function fetchAccount(address: string): Promise<AccountInfo | null> {
  const response = await fetch(`${relayUrl}/v1/accounts/${address}`);
  if (!response.ok) return null;
  return response.json() as Promise<AccountInfo>;
}

/** Derived margin/PnL metrics for a single-market cross-margin account. Display only — floats. */
export interface AccountMetrics {
  sizeBtc: number;
  entryPrice: number;
  markPrice: number;
  collateralUsdc: number;
  unrealizedPnl: number;
  equity: number;
  notional: number;
  marginUsed: number;
  maintenanceMargin: number;
  /** maintenance margin / equity; liquidation at >= 1 */
  marginRatio: number | null;
  liquidationPrice: number | null;
}

export function deriveMetrics(account: AccountInfo | undefined, market: MarketInfo | undefined): AccountMetrics | null {
  if (!account || !market) return null;
  const position = account.positions.find((row) => row.market_id === market.marketId);
  const sizeBtc = Number(position?.size ?? "0") / WAD;
  const entryPrice = Number(position?.entry_price ?? "0") / WAD;
  const markPrice = Number(market.markPrice) / WAD;
  const collateralUsdc = Number(account.collateral) / USDC;
  const imr = Number(market.initialMarginRate) / WAD;
  const mmr = Number(market.maintenanceMarginRate) / WAD;
  const unrealizedPnl = sizeBtc * (markPrice - entryPrice);
  const equity = collateralUsdc + unrealizedPnl;
  const notional = Math.abs(sizeBtc) * markPrice;
  const marginUsed = notional * imr;
  const maintenanceMargin = notional * mmr;
  const marginRatio = equity > 0 && notional > 0 ? maintenanceMargin / equity : null;
  let liquidationPrice: number | null = null;
  if (sizeBtc > 0) {
    const price = (entryPrice * sizeBtc - collateralUsdc) / (sizeBtc * (1 - mmr));
    liquidationPrice = price > 0 ? price : null;
  } else if (sizeBtc < 0) {
    const short = Math.abs(sizeBtc);
    liquidationPrice = (collateralUsdc + short * entryPrice) / (short * (1 + mmr));
  }
  return { sizeBtc, entryPrice, markPrice, collateralUsdc, unrealizedPnl, equity, notional, marginUsed, maintenanceMargin, marginRatio, liquidationPrice };
}

export async function cancelOrder(
  account: string,
  clientOrderId: string,
  timestamp: number,
  signature: string,
): Promise<void> {
  const response = await fetch(`${matcherUrl}/v1/orders/${account}/${clientOrderId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ timestamp, signature }),
  });
  if (!response.ok && response.status !== 404) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `cancel failed (${response.status})`);
  }
}
