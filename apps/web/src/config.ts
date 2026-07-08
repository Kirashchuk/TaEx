import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { ARC_TESTNET_DEPLOYMENT, arcTestnet } from "@templars/shared";

export const wagmiConfig = createConfig({
  chains: [arcTestnet],
  connectors: [injected()],
  transports: { [arcTestnet.id]: http() },
});

// Defaults go through the vite dev proxy (vite.config.ts), so the app works on
// localhost and over the LAN from a single port without any environment setup.
export const matcherUrl = import.meta.env.VITE_MATCHER_URL ?? "/matcher-api";
export const matcherWsUrl = import.meta.env.VITE_MATCHER_WS_URL ?? defaultMatcherWsUrl();
export const relayUrl = import.meta.env.VITE_RELAY_API_URL ?? "/relay-api";
export const settlementEngineAddress = (import.meta.env.VITE_SETTLEMENT_ENGINE_ADDRESS ??
  ARC_TESTNET_DEPLOYMENT.settlementEngine) as `0x${string}`;
export const collateralVaultAddress = (import.meta.env.VITE_COLLATERAL_VAULT_ADDRESS ??
  ARC_TESTNET_DEPLOYMENT.collateralVault) as `0x${string}`;
export const signerRegistryAddress = (import.meta.env.VITE_SIGNER_REGISTRY_ADDRESS ??
  ARC_TESTNET_DEPLOYMENT.signerRegistry) as `0x${string}`;

function defaultMatcherWsUrl(): string {
  if (typeof window === "undefined") return "ws://127.0.0.1:8080/ws";
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${window.location.host}/matcher-ws`;
}
