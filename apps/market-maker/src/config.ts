import { getAddress } from "ethers";
import { z } from "zod";

const schema = z.object({
  ARC_TESTNET_RPC_URL: z.string().url().default("https://rpc.testnet.arc.network"),
  SETTLEMENT_ENGINE_ADDRESS: z.string(),
  COLLATERAL_VAULT_ADDRESS: z.string(),
  POSITION_LEDGER_ADDRESS: z.string(),
  ORACLE_ADAPTER_ADDRESS: z.string(),
  MAKER_VAULT_ADDRESS: z.string().optional(),
  // The exchange account the bot quotes for. In the self-custody model (ADR-0005 v2)
  // this is the MakerVault address and the key below is a delegated session signer;
  // if unset, the bot quotes for its own key's address (legacy operator-EOA model).
  MM_TRADING_ACCOUNT: z.string().optional(),
  MATCHER_HTTP_URL: z.string().url().default("http://127.0.0.1:8080"),
  MATCHER_WS_URL: z.string().url().default("ws://127.0.0.1:8080/ws"),
  MM_KEYSTORE_PATH: z.string().optional(),
  MM_KEYSTORE_PASSWORD: z.string().optional(),
  MM_PRIVATE_KEY: z.string().optional(),
  MM_LEVELS: z.coerce.number().int().positive().max(10).default(2),
  MM_BASE_SPREAD_BPS: z.coerce.bigint().positive().default(20n),
  MM_LEVEL_SPACING_BPS: z.coerce.bigint().positive().default(15n),
  MM_LOTS_PER_LEVEL: z.coerce.bigint().positive().default(2n),
  MM_MAX_INVENTORY_LOTS: z.coerce.bigint().positive().default(20n),
  MM_MAX_SKEW_BPS: z.coerce.bigint().nonnegative().default(15n),
  MM_UTILIZATION_BPS: z.coerce.bigint().positive().max(10_000n).default(8_000n),
  MM_REPRICE_THRESHOLD_BPS: z.coerce.bigint().nonnegative().default(5n),
  MM_ORDER_EXPIRY_SEC: z.coerce.number().int().min(120).default(900),
  MM_EXPIRY_RENEW_SEC: z.coerce.number().int().positive().default(120),
  MM_MAX_FEE_RATE: z.coerce.bigint().nonnegative().default(500_000_000_000_000n),
  MM_ORACLE_STALE_SEC: z.coerce.number().int().positive().default(60),
  MM_TICK_MS: z.coerce.number().int().min(500).default(2_000),
  MM_CHAIN_REFRESH_SEC: z.coerce.number().int().positive().default(15),
  MM_ORDERS_FILE: z.string().default(".runtime/market-maker/orders.json"),
  MM_DRY_RUN: z.coerce.boolean().default(false),
});

export interface BotConfig {
  rpcUrl: string;
  settlementEngine: string;
  collateralVault: string;
  positionLedger: string;
  oracleAdapter: string;
  makerVault?: string;
  tradingAccount?: string;
  matcherHttpUrl: string;
  matcherWsUrl: string;
  keystorePath?: string;
  keystorePassword?: string;
  privateKey?: string;
  levels: number;
  baseSpreadBps: bigint;
  levelSpacingBps: bigint;
  lotsPerLevel: bigint;
  maxInventoryLots: bigint;
  maxSkewBps: bigint;
  utilizationBps: bigint;
  repriceThresholdBps: bigint;
  orderExpirySec: number;
  expiryRenewSec: number;
  maxFeeRate: bigint;
  oracleStaleSec: number;
  tickMs: number;
  chainRefreshSec: number;
  ordersFile: string;
  dryRun: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BotConfig {
  const value = schema.parse(env);
  if (!value.MM_PRIVATE_KEY && !(value.MM_KEYSTORE_PATH && value.MM_KEYSTORE_PASSWORD)) {
    throw new Error("set MM_PRIVATE_KEY or MM_KEYSTORE_PATH + MM_KEYSTORE_PASSWORD");
  }
  return {
    rpcUrl: value.ARC_TESTNET_RPC_URL,
    settlementEngine: getAddress(value.SETTLEMENT_ENGINE_ADDRESS),
    collateralVault: getAddress(value.COLLATERAL_VAULT_ADDRESS),
    positionLedger: getAddress(value.POSITION_LEDGER_ADDRESS),
    oracleAdapter: getAddress(value.ORACLE_ADAPTER_ADDRESS),
    ...(value.MAKER_VAULT_ADDRESS ? { makerVault: getAddress(value.MAKER_VAULT_ADDRESS) } : {}),
    ...(value.MM_TRADING_ACCOUNT ? { tradingAccount: getAddress(value.MM_TRADING_ACCOUNT) } : {}),
    matcherHttpUrl: value.MATCHER_HTTP_URL,
    matcherWsUrl: value.MATCHER_WS_URL,
    ...(value.MM_KEYSTORE_PATH ? { keystorePath: value.MM_KEYSTORE_PATH } : {}),
    ...(value.MM_KEYSTORE_PASSWORD ? { keystorePassword: value.MM_KEYSTORE_PASSWORD } : {}),
    ...(value.MM_PRIVATE_KEY ? { privateKey: value.MM_PRIVATE_KEY } : {}),
    levels: value.MM_LEVELS,
    baseSpreadBps: value.MM_BASE_SPREAD_BPS,
    levelSpacingBps: value.MM_LEVEL_SPACING_BPS,
    lotsPerLevel: value.MM_LOTS_PER_LEVEL,
    maxInventoryLots: value.MM_MAX_INVENTORY_LOTS,
    maxSkewBps: value.MM_MAX_SKEW_BPS,
    utilizationBps: value.MM_UTILIZATION_BPS,
    repriceThresholdBps: value.MM_REPRICE_THRESHOLD_BPS,
    orderExpirySec: value.MM_ORDER_EXPIRY_SEC,
    expiryRenewSec: value.MM_EXPIRY_RENEW_SEC,
    maxFeeRate: value.MM_MAX_FEE_RATE,
    oracleStaleSec: value.MM_ORACLE_STALE_SEC,
    tickMs: value.MM_TICK_MS,
    chainRefreshSec: value.MM_CHAIN_REFRESH_SEC,
    ordersFile: value.MM_ORDERS_FILE,
    dryRun: value.MM_DRY_RUN,
  };
}
