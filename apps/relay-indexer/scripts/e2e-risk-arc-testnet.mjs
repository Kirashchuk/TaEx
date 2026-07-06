import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const matcherUrl = process.env.MATCHER_HTTP_URL ?? "http://127.0.0.1:8080";
const relayUrl = process.env.RELAY_API_URL ?? "http://127.0.0.1:8787";
const chainId = 5_042_002;
const marketId = "0x4254432d50455250000000000000000000000000000000000000000000000000";
const usdc = "0x3600000000000000000000000000000000000000";
const addresses = {
  engine: required("SETTLEMENT_ENGINE_ADDRESS"), vault: required("COLLATERAL_VAULT_ADDRESS"),
  ledger: required("POSITION_LEDGER_ADDRESS"), oracle: required("ORACLE_ADAPTER_ADDRESS"),
  risk: required("RISK_CONFIG_ADDRESS"),
};
const provider = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true });
const gas = { gasPrice: 21_000_000_000n };
const deployerEnv = await readEnv(resolve(runtime, "deployer.env"));
const relayEnv = await readEnv(resolve(runtime, "relay.env"));
const traderEnv = await readEnv(resolve(runtime, "e2e-traders.env"));
const deployer = (await decrypt(deployerEnv.DEPLOYER_KEYSTORE_PATH, (await readFile(deployerEnv.DEPLOYER_PASSWORD_FILE, "utf8")).trim())).connect(provider);
const relay = (await decrypt(relayEnv.RELAY_KEYSTORE_PATH, relayEnv.RELAY_KEYSTORE_PASSWORD)).connect(provider);
const a = (await decrypt(traderEnv.TRADER_A_KEYSTORE_PATH, traderEnv.TRADER_A_KEYSTORE_PASSWORD)).connect(provider);
const b = (await decrypt(traderEnv.TRADER_B_KEYSTORE_PATH, traderEnv.TRADER_B_KEYSTORE_PASSWORD)).connect(provider);

const erc20 = (signer) => new Contract(usdc, ["function approve(address,uint256) returns (bool)"], signer);
const vault = (signer) => new Contract(addresses.vault, ["function deposit(uint256)", "function collateralOf(address) view returns (uint256)", "function isSolvent() view returns (bool)"], signer);
const ledger = new Contract(addresses.ledger, [
  "function getPosition(address,bytes32) view returns ((int256 size,uint256 entryPrice,int256 realizedPnl,int256 lastFundingIndex))",
  "function systemExposure(bytes32) view returns (int256)",
], provider);
const oracle = new Contract(addresses.oracle, [
  "function getPrice(bytes32) view returns (uint256,uint256,uint256,uint256)",
  "function publish(bytes32,uint256,uint256,uint256,uint256)",
], deployer);
const risk = new Contract(addresses.risk, [
  "function getConfig(bytes32) view returns ((uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
  "function setConfig(bytes32,(uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
], deployer);
const engine = new Contract(addresses.engine, [
  "function updateFunding(bytes32,int256,uint256)", "function fundingEpoch(bytes32) view returns (uint256)",
  "function liquidate(address,bytes32,uint256)",
], deployer);
const original = await risk.getConfig(marketId);
const report = { chainId, traders: [a.address, b.address], transactions: {}, status: "running" };
let changed = false;

try {
  await topUpDeployer();
  const testConfig = { ...tupleRisk(original), initialMarginRate: 200_000_000_000_000n, maintenanceMarginRate: 190_000_000_000_000n, liquidationFeeRate: 0n, maxOracleAge: 120n };
  report.transactions.setTestRisk = await sent(await risk.setConfig(marketId, testConfig, { ...gas, gasLimit: 180_000n }));
  changed = true;
  await depositIfEmpty(a, 4_000n, "traderA");
  await depositIfEmpty(b, 4_000n, "traderB");
  await waitFor(async () => (await account(a.address)).collateral === "4000" && (await account(b.address)).collateral === "4000", "risk deposits");
  await publish(60_000_000_000_000_000_000_000n);
  await waitFor(async () => {
    const response = await fetch(`${matcherUrl}/v1/risk/${a.address}`, { headers: { authorization: `Bearer ${required("RISK_API_TOKEN")}` } });
    if (!response.ok) return false;
    const snapshot = await response.json();
    return snapshot?.initialMarginRate === testConfig.initialMarginRate.toString()
      && Math.floor(Date.now() / 1_000) - snapshot.updatedAt <= 4;
  }, "fresh matcher risk snapshot");

  const quantity = 200_000_000_000_000n;
  const entry = 60_000_000_000_000_000_000_000n;
  const existingFills = await json(`${matcherUrl}/v1/fills`);
  const pending = existingFills.find((fill) => fill.maker?.order?.nonce === 101 && fill.taker?.order?.nonce === 101);
  if (pending) {
    report.fill = pending;
  } else {
    const long = await signedOrder(a, quantity, entry, 101);
    const short = await signedOrder(b, -quantity, entry, 101);
    await place(long);
    const fills = await place(short);
    if (fills.length !== 1) throw new Error(`expected one opening fill, got ${fills.length}`);
    report.fill = fills[0];
  }
  await waitForPositions(quantity, -quantity, "risk positions");

  const epoch = await engine.fundingEpoch(marketId) + 1n;
  report.transactions.updateFunding = await sent(await engine.updateFunding(marketId, 5_000_000_000_000_000_000n, epoch, { ...gas, gasLimit: 140_000n }));
  await publish(59_988_000_000_000_000_000_000n);
  report.transactions.liquidateLong = await sent(await engine.liquidate(a.address, marketId, quantity, { ...gas, gasLimit: 300_000n }));
  await publish(60_024_000_000_000_000_000_000n);
  report.transactions.liquidateShort = await sent(await engine.liquidate(b.address, marketId, quantity, { ...gas, gasLimit: 300_000n }));
  await waitForPositions(0n, 0n, "liquidated positions");
  const exposure = await ledger.systemExposure(marketId);
  if (exposure !== 0n) throw new Error(`system exposure is ${exposure}`);

  report.transactions.restoreRisk = await sent(await risk.setConfig(marketId, tupleRisk(original), { ...gas, gasLimit: 180_000n }));
  changed = false;
  await publish(60_000_000_000_000_000_000_000n);
  const reconcile = await json(`${relayUrl}/v1/reconcile`);
  if (reconcile.mismatches?.length) throw new Error(`reconciliation mismatches: ${JSON.stringify(reconcile.mismatches)}`);
  if (!(await vault(provider).isSolvent())) throw new Error("vault is insolvent");
  report.reconcile = reconcile;
  report.systemExposure = exposure.toString();
  report.status = "passed";
} finally {
  if (changed) await sent(await risk.setConfig(marketId, tupleRisk(original), { ...gas, gasLimit: 180_000n }));
}

console.log(JSON.stringify(report, null, 2));

async function topUpDeployer() {
  const target = 12_000_000_000_000_000n;
  let balance = await provider.getBalance(deployer.address);
  for (const [label, signer, reserve] of [["traderA", a, 1_200_000_000_000_000n], ["traderB", b, 1_200_000_000_000_000n], ["relay", relay, 10_000_000_000_000_000n]]) {
    if (balance >= target) break;
    const sourceBalance = await provider.getBalance(signer.address);
    const transferable = sourceBalance > reserve + 700_000_000_000_000n ? sourceBalance - reserve - 700_000_000_000_000n : 0n;
    const amount = transferable < target - balance ? transferable : target - balance;
    if (amount === 0n) continue;
    report.transactions[`topUpFrom${label}`] = await sent(await signer.sendTransaction({ to: deployer.address, value: amount, ...gas, gasLimit: 30_000n }));
    balance = await provider.getBalance(deployer.address);
  }
  if (balance < target) throw new Error(`deployer balance ${balance} is below required test gas ${target}`);
}

async function depositIfEmpty(signer, amount, label) {
  const existing = await vault(provider).collateralOf(signer.address);
  if (existing === amount) return;
  if (existing !== 0n) throw new Error(`${label} collateral is ${existing}, expected 0 or ${amount}`);
  report.transactions[`${label}Approve`] = await sent(await erc20(signer).approve(addresses.vault, amount, { ...gas, gasLimit: 100_000n }));
  report.transactions[`${label}Deposit`] = await sent(await vault(signer).deposit(amount, { ...gas, gasLimit: 160_000n }));
}

async function publish(price) {
  const current = await oracle.getPrice(marketId);
  const key = `oracleSequence${current[3] + 1n}`;
  report.transactions[key] = await sent(await oracle.publish(marketId, price, Math.floor(Date.now() / 1_000), 10_000_000_000_000_000_000n, current[3] + 1n, { ...gas, gasLimit: 140_000n }));
}

async function signedOrder(signer, quantity, limitPrice, nonce) {
  const order = { account: signer.address, marketId, quantity, limitPrice, nonce, expiry: Math.floor(Date.now() / 1_000) + 300, maxFeeRate: 500_000_000_000_000n, reduceOnly: false, clientOrderId: `0x${randomBytes(32).toString("hex")}` };
  const signature = await signer.signTypedData(
    { name: "Templars Exchange", version: "1", chainId, verifyingContract: addresses.engine },
    { Order: [
      { name: "account", type: "address" }, { name: "marketId", type: "bytes32" }, { name: "quantity", type: "int256" },
      { name: "limitPrice", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "expiry", type: "uint256" },
      { name: "maxFeeRate", type: "uint256" }, { name: "reduceOnly", type: "bool" }, { name: "clientOrderId", type: "bytes32" },
    ] }, order,
  );
  return Object.fromEntries(Object.entries({ ...order, signature }).map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : value]));
}

async function place(order) { const response = await fetch(`${matcherUrl}/v1/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) }); const body = await response.text(); if (!response.ok) throw new Error(`matcher ${response.status}: ${body}`); return JSON.parse(body); }
async function waitForPositions(aSize, bSize, label) { await waitFor(async () => { const [pa, pb] = await Promise.all([ledger.getPosition(a.address, marketId), ledger.getPosition(b.address, marketId)]); return pa.size === aSize && pb.size === bSize; }, label, 40_000); }
async function waitFor(check, label, timeout = 25_000) { const deadline = Date.now() + timeout; while (Date.now() < deadline) { if (await check()) return; await new Promise((resolveDelay) => setTimeout(resolveDelay, 500)); } throw new Error(`timed out waiting for ${label}`); }
async function account(address) { return json(`${relayUrl}/v1/accounts/${address}`); }
async function json(url) { const response = await fetch(url); if (!response.ok) throw new Error(`${url} returned ${response.status}`); return response.json(); }
async function sent(tx) { const receipt = await tx.wait(1); if (receipt.status !== 1) throw new Error(`transaction failed: ${tx.hash}`); return tx.hash; }
async function decrypt(path, password) { return Wallet.fromEncryptedJson(await readFile(path, "utf8"), password); }
async function readEnv(path) { return Object.fromEntries((await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2))); }
function required(name) { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; }
function tupleRisk(config) { return { initialMarginRate: config.initialMarginRate, maintenanceMarginRate: config.maintenanceMarginRate, liquidationFeeRate: config.liquidationFeeRate, maxOpenInterest: config.maxOpenInterest, maxPositionSize: config.maxPositionSize, maxPriceDeviation: config.maxPriceDeviation, maxOracleAge: config.maxOracleAge, maxFundingRate: config.maxFundingRate, minOrderNotional: config.minOrderNotional }; }
