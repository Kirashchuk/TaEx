import { defineChain, type Address, type Hex } from "viem";
import { z } from "zod";

export const ARC_CHAIN_ID = 5_042_002;
export const ARC_USDC = "0x3600000000000000000000000000000000000000" as Address;
export const BTC_PERP_MARKET_ID =
  "0x4254432d50455250000000000000000000000000000000000000000000000000" as Hex;

/** Contract addresses from deployments/arc-testnet/manifest.json — keep in sync on redeploys. */
export const ARC_TESTNET_DEPLOYMENT = {
  collateralVault: "0x9E675Faf4c29FC7323C2ea03aA5ff0EF0f64eCe0",
  marketRegistry: "0xfB7fEA10464b5030b6Ccf80B7C9Cd3F325D12863",
  riskConfig: "0x0e16b26530d6F837c3CD220Bb1d0180745877f56",
  positionLedger: "0x68E69A18074A3578C383A4FcFfe3B04884c88Ab5",
  insuranceFund: "0x67AdE14769B27Fc9b2798630b774F441879F2479",
  oracleAdapter: "0x959672a0C03413D407a45E2612C03Ab9423C25fb",
  settlementEngine: "0xf0AaA58295C584B7fa592f73A3C21CfD3f7677b7",
  signerRegistry: "0x649B6ae7c37494e805d77C0F8BA1113F7B6128D3",
} as const satisfies Record<string, Address>;

export const signerRegistryAbi = [
  { type: "function", name: "approveSigner", stateMutability: "nonpayable", inputs: [{ name: "signer", type: "address" }, { name: "expiry", type: "uint256" }], outputs: [] },
  { type: "function", name: "revokeSigner", stateMutability: "nonpayable", inputs: [{ name: "signer", type: "address" }], outputs: [] },
  { type: "function", name: "signerExpiry", stateMutability: "view", inputs: [{ name: "account", type: "address" }, { name: "signer", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "isApproved", stateMutability: "view", inputs: [{ name: "account", type: "address" }, { name: "signer", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "event", name: "SignerApproved", inputs: [{ name: "account", type: "address", indexed: true }, { name: "signer", type: "address", indexed: true }, { name: "expiry", type: "uint256", indexed: false }] },
  { type: "event", name: "SignerRevoked", inputs: [{ name: "account", type: "address", indexed: true }, { name: "signer", type: "address", indexed: true }] },
] as const;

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

export const cancelTypes = {
  CancelOrder: [
    { name: "account", type: "address" },
    { name: "clientOrderId", type: "bytes32" },
    { name: "timestamp", type: "uint256" },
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
