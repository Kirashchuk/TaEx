import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { arcTestnet } from "@templars/shared";

export const wagmiConfig = createConfig({
  chains: [arcTestnet],
  connectors: [injected()],
  transports: { [arcTestnet.id]: http() },
});

export const matcherUrl = import.meta.env.VITE_MATCHER_URL ?? "http://127.0.0.1:8080";
export const matcherWsUrl = import.meta.env.VITE_MATCHER_WS_URL ?? "ws://127.0.0.1:8080/ws";
export const relayUrl = import.meta.env.VITE_RELAY_API_URL ?? "http://127.0.0.1:8787";
export const settlementEngineAddress = import.meta.env.VITE_SETTLEMENT_ENGINE_ADDRESS as `0x${string}` | undefined;
export const collateralVaultAddress = import.meta.env.VITE_COLLATERAL_VAULT_ADDRESS as `0x${string}` | undefined;

