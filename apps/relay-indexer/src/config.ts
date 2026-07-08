import { getAddress, type Address } from "viem";
import { z } from "zod";

const schema = z.object({
  ARC_TESTNET_RPC_URL: z.string().url().default("https://rpc.testnet.arc.network"),
  DATABASE_URL: z.string().min(1),
  SETTLEMENT_ENGINE_ADDRESS: z.string(),
  COLLATERAL_VAULT_ADDRESS: z.string(),
  POSITION_LEDGER_ADDRESS: z.string(),
  ORACLE_ADAPTER_ADDRESS: z.string(),
  RISK_CONFIG_ADDRESS: z.string(),
  SIGNER_REGISTRY_ADDRESS: z.string().optional(),
  DEPLOYMENT_BLOCK: z.coerce.bigint().nonnegative(),
  MATCHER_WS_URL: z.string().url().default("ws://127.0.0.1:8080/ws"),
  MATCHER_HTTP_URL: z.string().url().default("http://127.0.0.1:8080"),
  RISK_API_TOKEN: z.string().min(32),
  MAKER_FEE_RATE: z.coerce.bigint().nonnegative().max(10_000_000_000_000_000n).default(200_000_000_000_000n),
  TAKER_FEE_RATE: z.coerce.bigint().nonnegative().max(10_000_000_000_000_000n).default(500_000_000_000_000n),
  RELAY_KEYSTORE_PATH: z.string().optional(),
  RELAY_KEYSTORE_PASSWORD: z.string().optional(),
  RELAY_GAS_PRICE_WEI: z.coerce.bigint().positive().default(21_000_000_000n),
  RELAY_GAS_LIMIT: z.coerce.bigint().positive().default(500_000n),
  API_PORT: z.coerce.number().int().positive().default(8787),
});

export interface Config {
  rpcUrl: string;
  databaseUrl: string;
  settlementEngine: Address;
  collateralVault: Address;
  positionLedger: Address;
  oracleAdapter: Address;
  riskConfig: Address;
  signerRegistry?: Address;
  deploymentBlock: bigint;
  matcherWsUrl: string;
  matcherHttpUrl: string;
  riskApiToken: string;
  makerFeeRate: bigint;
  takerFeeRate: bigint;
  keystorePath?: string;
  keystorePassword?: string;
  relayGasPrice: bigint;
  relayGasLimit: bigint;
  apiPort: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const value = schema.parse(env);
  return {
    rpcUrl: value.ARC_TESTNET_RPC_URL,
    databaseUrl: value.DATABASE_URL,
    settlementEngine: getAddress(value.SETTLEMENT_ENGINE_ADDRESS),
    collateralVault: getAddress(value.COLLATERAL_VAULT_ADDRESS),
    positionLedger: getAddress(value.POSITION_LEDGER_ADDRESS),
    oracleAdapter: getAddress(value.ORACLE_ADAPTER_ADDRESS),
    riskConfig: getAddress(value.RISK_CONFIG_ADDRESS),
    ...(value.SIGNER_REGISTRY_ADDRESS ? { signerRegistry: getAddress(value.SIGNER_REGISTRY_ADDRESS) } : {}),
    deploymentBlock: value.DEPLOYMENT_BLOCK,
    matcherWsUrl: value.MATCHER_WS_URL,
    matcherHttpUrl: value.MATCHER_HTTP_URL,
    riskApiToken: value.RISK_API_TOKEN,
    makerFeeRate: value.MAKER_FEE_RATE,
    takerFeeRate: value.TAKER_FEE_RATE,
    ...(value.RELAY_KEYSTORE_PATH ? { keystorePath: value.RELAY_KEYSTORE_PATH } : {}),
    ...(value.RELAY_KEYSTORE_PASSWORD ? { keystorePassword: value.RELAY_KEYSTORE_PASSWORD } : {}),
    relayGasPrice: value.RELAY_GAS_PRICE_WEI,
    relayGasLimit: value.RELAY_GAS_LIMIT,
    apiPort: value.API_PORT,
  };
}
