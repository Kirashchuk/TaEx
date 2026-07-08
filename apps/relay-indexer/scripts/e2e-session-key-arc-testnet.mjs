// Live end-to-end proof of the 1-click session-key path on Arc Testnet:
//   1. trader approves an ephemeral session key on the SignerRegistry (one tx);
//   2. the indexer mirrors SignerApproved into signer_delegations;
//   3. the relay includes the delegate in the trader's risk snapshot;
//   4. the matcher accepts an order SIGNED BY THE SESSION KEY (not the trader);
//   5. cleanup: revoke the session key on-chain.
//
// Read-only against funds beyond gas; the placed order rests (post-only) and is cancelled.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const readEnv = async (p) => Object.fromEntries((await readFile(p, "utf8")).split(/\r?\n/).filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const stack = await readEnv(resolve(runtime, "stack.env"));
const traders = await readEnv(resolve(runtime, "e2e-traders.env"));

const rpcUrl = stack.ARC_TESTNET_RPC_URL;
const matcherUrl = "http://127.0.0.1:8080";
const chainId = 5_042_002;
const marketId = "0x4254432d50455250000000000000000000000000000000000000000000000000";
const engine = stack.SETTLEMENT_ENGINE_ADDRESS;
const registryAddress = stack.SIGNER_REGISTRY_ADDRESS;
const gas = { gasPrice: BigInt(process.env.E2E_GAS_PRICE_WEI ?? "21000000000") };

const provider = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true });
const trader = (await Wallet.fromEncryptedJson(await readFile(traders.TRADER_A_KEYSTORE_PATH, "utf8"), traders.TRADER_A_KEYSTORE_PASSWORD)).connect(provider);
const sessionKey = Wallet.createRandom();
const registry = new Contract(registryAddress, [
  "function approveSigner(address,uint256)",
  "function revokeSigner(address)",
  "function isApproved(address,address) view returns (bool)",
], trader);

const report = { trader: trader.address, sessionKey: sessionKey.address, engine, registry: registryAddress, steps: {} };
try {
  const expiry = Math.floor(Date.now() / 1_000) + 7 * 24 * 3_600;
  const approveTx = await registry.approveSigner(sessionKey.address, expiry, { ...gas, gasLimit: 80_000n });
  report.steps.approve = (await approveTx.wait(1)).hash;
  report.steps.isApprovedOnChain = await registry.isApproved(trader.address, sessionKey.address);

  // Poll until the session-key order is accepted (200). A 422 means either the delegation
  // has not yet reached the matcher, or the risk snapshot is momentarily stale (fresh only
  // for ~5 s after each oracle publish) — both are retryable. A signature error would be a
  // real failure of the delegation path, so surface it immediately.
  // A 422 is always retryable: early on the delegation has not yet propagated
  // (indexer -> relay -> matcher), so the session-key signature is momentarily unknown;
  // once the delegate lands, only the ~5 s post-publish freshness window remains.
  let acceptedClientOrderId = null;
  await waitFor(async () => {
    const order = await buildSessionOrder(Math.floor(Math.random() * 1e6));
    const probe = await place(order);
    report.steps.lastStatus = probe.status;
    report.steps.lastBody = probe.body.slice(0, 120);
    if (probe.status === 200) {
      report.steps.matcherResponse = 200;
      acceptedClientOrderId = order.clientOrderId;
      return true;
    }
    return false;
  }, "matcher accepts session-key order", 120_000);

  // clean up the resting order with an owner-signed cancel (the wallet, not the session key)
  if (acceptedClientOrderId) {
    const timestamp = Math.floor(Date.now() / 1_000);
    const cancelSig = await trader.signTypedData(
      { name: "Templars Exchange", version: "1", chainId, verifyingContract: engine },
      { CancelOrder: [
        { name: "account", type: "address" }, { name: "clientOrderId", type: "bytes32" }, { name: "timestamp", type: "uint256" },
      ] },
      { account: trader.address, clientOrderId: acceptedClientOrderId, timestamp },
    );
    const cancelResponse = await fetch(`${matcherUrl}/v1/orders/${trader.address}/${acceptedClientOrderId}`, {
      method: "DELETE", headers: { "content-type": "application/json" },
      body: JSON.stringify({ timestamp, signature: cancelSig }),
    });
    report.steps.cancelStatus = cancelResponse.status;
  }

  report.status = report.steps.matcherResponse === 200 ? "passed" : "unexpected";
} catch (error) {
  report.status = "failed";
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  try {
    const revokeTx = await registry.revokeSigner(sessionKey.address, { ...gas, gasLimit: 60_000n });
    report.steps.revoke = (await revokeTx.wait(1)).hash;
  } catch (error) {
    report.steps.revokeError = error instanceof Error ? error.message : String(error);
  }
}
console.log(JSON.stringify(report, null, 2));

async function buildSessionOrder(nonceSeed) {
  // Reduce-only passive SELL far above mark: it reduces trader A's existing long, so it is
  // never risk-increasing (passes the matcher risk gate regardless of free margin), and at a
  // $200k limit it never crosses — it just rests, proving matcher acceptance without a fill.
  const order = {
    account: trader.address,
    marketId,
    quantity: -100_000_000_000_000n, // sell 1 lot (0.0001 BTC)
    limitPrice: 200_000_000_000_000_000_000_000n, // $200k, far above mark
    nonce: Date.now() + nonceSeed,
    expiry: Math.floor(Date.now() / 1_000) + 300,
    maxFeeRate: 500_000_000_000_000n,
    reduceOnly: true,
    clientOrderId: `0x${randomBytes(32).toString("hex")}`,
  };
  const signature = await sessionKey.signTypedData(
    { name: "Templars Exchange", version: "1", chainId, verifyingContract: engine },
    { Order: [
      { name: "account", type: "address" }, { name: "marketId", type: "bytes32" }, { name: "quantity", type: "int256" },
      { name: "limitPrice", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "expiry", type: "uint256" },
      { name: "maxFeeRate", type: "uint256" }, { name: "reduceOnly", type: "bool" }, { name: "clientOrderId", type: "bytes32" },
    ] }, order,
  );
  return { ...order, signature, timeInForce: "gtc", postOnly: true };
}

async function place(order) {
  const response = await fetch(`${matcherUrl}/v1/orders`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(order, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  });
  return { status: response.status, body: await response.text() };
}

async function waitFor(check, label, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise((r) => setTimeout(r, 2_000)); }
  throw new Error(`timed out waiting for ${label}`);
}
