import { defineChain, type Address, type Hex } from "viem";
import { z } from "zod";

export const ARC_CHAIN_ID = 5_042_002;
export const ARC_USDC = "0x3600000000000000000000000000000000000000" as Address;
export const BTC_PERP_MARKET_ID =
  "0x4254432d50455250000000000000000000000000000000000000000000000000" as Hex;

export const arcTestnet = defineChain({
  id: ARC_CHAIN_ID,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: {
    default: {
      http: ["https://rpc.testnet.arc.network"],
      webSocket: ["wss://rpc.testnet.arc.network"],
    },
  },
  blockExplorers: {
    default: { name: "Arcscan", url: "https://testnet.arcscan.app" },
  },
  testnet: true,
});

const bigintString = z.string().regex(/^-?[0-9]+$/).transform(BigInt);

export const orderSchema = z.object({
  account: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  marketId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  quantity: bigintString,
  limitPrice: bigintString.pipe(z.bigint().positive()),
  nonce: bigintString.pipe(z.bigint().nonnegative()),
  expiry: bigintString.pipe(z.bigint().positive()),
  maxFeeRate: bigintString.pipe(z.bigint().nonnegative()),
  reduceOnly: z.boolean(),
  clientOrderId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
});

export type SignedOrder = z.infer<typeof orderSchema>;

export const orderTypes = {
  Order: [
    { name: "account", type: "address" },
    { name: "marketId", type: "bytes32" },
    { name: "quantity", type: "int256" },
    { name: "limitPrice", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
    { name: "maxFeeRate", type: "uint256" },
    { name: "reduceOnly", type: "bool" },
    { name: "clientOrderId", type: "bytes32" },
  ],
} as const;

export function orderDomain(verifyingContract: Address) {
  return {
    name: "Templars Exchange",
    version: "1",
    chainId: ARC_CHAIN_ID,
    verifyingContract,
  } as const;
}

export function arcscanTx(hash: Hex): string {
  return `https://testnet.arcscan.app/tx/${hash}`;
}

export { protocolAbi, vaultAbi, ledgerAbi, oracleAbi, riskConfigAbi, erc20Abi } from "./protocolAbi.js";
