// Gas balance monitor for Arc Testnet operational wallets (native gas = USDC, 1e18 wei = 1 USDC).
// Reads wallet addresses from .runtime keystores, checks balances over plain JSON-RPC (no deps),
// and reports thresholds so callers can alert or halt the oracle before the last gas is burned.
//
// Exit codes: 0 = ok, 1 = warning (below GAS_WARN_WEI), 2 = critical (below GAS_STOP_WEI).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
// Oracle burns ~0.001 USDC per publish (~3.5/day at 25s); settleFill reserves 500k gas ≈ 0.0102 USDC.
const warnWei = BigInt(process.env.GAS_WARN_WEI ?? "300000000000000000"); // 0.30 USDC ≈ 2h oracle runway
const stopWei = BigInt(process.env.GAS_STOP_WEI ?? "50000000000000000"); // 0.05 USDC ≈ 4 settleFill reservations

// The keeper runs on a deliberately small budget (one liquidation reserves ~0.0074 USDC),
// so it carries its own thresholds instead of the oracle-sized global ones.
const wallets = [
  { name: "deployer", role: "oracle publisher + admin", keystore: resolve(runtime, "keystores", "deployer.json"), warn: warnWei, stop: stopWei },
  { name: "relay", role: "settleFill submitter", keystore: resolve(runtime, "keystores", "relay.json"), warn: warnWei, stop: stopWei },
  {
    name: "keeper", role: "funding + liquidations", keystore: resolve(runtime, "keystores", "keeper.json"), optional: true,
    warn: BigInt(process.env.KEEPER_GAS_WARN_WEI ?? "20000000000000000"), // 0.02 USDC
    stop: BigInt(process.env.KEEPER_GAS_STOP_WEI ?? "5000000000000000"), // 0.005 USDC
  },
];

const results = [];
for (const wallet of wallets) {
  let keystore;
  try {
    keystore = JSON.parse(await readFile(wallet.keystore, "utf8"));
  } catch (error) {
    if (wallet.optional) continue;
    throw error;
  }
  const address = `0x${keystore.address}`;
  const balance = await getBalance(address);
  const status = balance < wallet.stop ? "critical" : balance < wallet.warn ? "warning" : "ok";
  results.push({ name: wallet.name, role: wallet.role, address, balanceWei: balance.toString(), balanceUsdc: formatUsdc(balance), status });
}

const worst = results.some((r) => r.status === "critical") ? 2 : results.some((r) => r.status === "warning") ? 1 : 0;
console.log(JSON.stringify({
  checkedAt: new Date().toISOString(),
  rpcUrl,
  warnUsdc: formatUsdc(warnWei),
  stopUsdc: formatUsdc(stopWei),
  wallets: results,
  status: ["ok", "warning", "critical"][worst],
}));
// process.exit() here trips a libuv assertion on Windows while undici sockets unwind
process.exitCode = worst;

async function getBalance(address) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`RPC returned ${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error(`RPC error: ${body.error.message}`);
  return BigInt(body.result);
}

function formatUsdc(wei) {
  return (Number(wei / 1_000_000_000_000n) / 1_000_000).toFixed(6);
}
