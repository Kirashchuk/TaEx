import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet, parseEther } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const matcherUrl = process.env.MATCHER_HTTP_URL ?? "http://127.0.0.1:8080";
const relayUrl = process.env.RELAY_API_URL ?? "http://127.0.0.1:8787";
const chainId = 5_042_002;
const marketId = "0x4254432d50455250000000000000000000000000000000000000000000000000";
const usdc = "0x3600000000000000000000000000000000000000";
const engineAddress = required("SETTLEMENT_ENGINE_ADDRESS");
const vaultAddress = required("COLLATERAL_VAULT_ADDRESS");
const ledgerAddress = required("POSITION_LEDGER_ADDRESS");
const oracleAddress = required("ORACLE_ADAPTER_ADDRESS");
const riskAddress = required("RISK_CONFIG_ADDRESS");
const provider = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true });
const gas = { gasPrice: 25_000_000_000n };

const deployerEnv = await readEnv(resolve(runtime, "deployer.env"));
const relayEnv = await readEnv(resolve(runtime, "relay.env"));
const deployerPassword = (await readFile(deployerEnv.DEPLOYER_PASSWORD_FILE, "utf8")).trim();
const deployer = (await decrypt(deployerEnv.DEPLOYER_KEYSTORE_PATH, deployerPassword)).connect(provider);
const relay = (await decrypt(relayEnv.RELAY_KEYSTORE_PATH, relayEnv.RELAY_KEYSTORE_PASSWORD)).connect(provider);
const [traderA, traderB] = await loadOrCreateTraders();
const a = traderA.connect(provider);
const b = traderB.connect(provider);

const erc20 = (signer) => new Contract(usdc, [
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
], signer);
const vault = (signer) => new Contract(vaultAddress, [
  "function deposit(uint256)",
  "function withdraw(uint256,address)",
  "function collateralOf(address) view returns (uint256)",
  "function isSolvent() view returns (bool)",
], signer);
const ledger = new Contract(ledgerAddress, [
  "function getPosition(address,bytes32) view returns ((int256 size,uint256 entryPrice,int256 realizedPnl,int256 lastFundingIndex))",
], provider);
const oracle = new Contract(oracleAddress, [
  "function getPrice(bytes32) view returns (uint256,uint256,uint256,uint256)",
  "function publish(bytes32,uint256,uint256,uint256,uint256)",
], deployer);
const risk = new Contract(riskAddress, [
  "function getConfig(bytes32) view returns ((uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
  "function setConfig(bytes32,(uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
], deployer);

const originalRisk = await risk.getConfig(marketId);
let riskChanged = false;
const report = { chainId, traders: [a.address, b.address], transactions: {}, fills: [] };

try {
  await ensureFunding(deployer, a.address, parseEther("0.025"), "fundTraderA");
  await ensureFunding(relay, b.address, parseEther("0.025"), "fundTraderB");
  await ensureFunding(deployer, relay.address, parseEther("0.030"), "topUpRelay");

  const testRisk = { ...tupleRisk(originalRisk), initialMarginRate: 500_000_000_000_000n, maintenanceMarginRate: 300_000_000_000_000n };
  report.transactions.setTestRisk = await sent(await risk.setConfig(marketId, testRisk, { ...gas, gasLimit: 180_000n }));
  riskChanged = true;
  await publishFreshOracle();

  await deposit(a, 14_000n, "traderA");
  await deposit(b, 14_000n, "traderB");
  await waitFor(async () => (await accountProjection(a.address)).collateral === "14000", "trader A projection");
  await waitFor(async () => (await accountProjection(b.address)).collateral === "14000", "trader B projection");
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_500));

  const quantity = 200_000_000_000_000n;
  const price = 60_000_000_000_000_000_000_000n;
  await publishFreshOracle();
  const openSell = await signedOrder(a, -quantity, price, 1, false);
  const openBuy = await signedOrder(b, quantity, price, 1, false);
  await place(openSell);
  report.fills.push(...await place(openBuy));
  await waitForPositions(-quantity, quantity, "open positions");

  await publishFreshOracle();
  const closeSell = await signedOrder(b, -quantity, price, 2, true);
  const closeBuy = await signedOrder(a, quantity, price, 2, true);
  await place(closeSell);
  report.fills.push(...await place(closeBuy));
  await waitForPositions(0n, 0n, "closed positions");

  report.transactions.restoreRisk = await sent(await risk.setConfig(marketId, tupleRisk(originalRisk), { ...gas, gasLimit: 180_000n }));
  riskChanged = false;
  await publishFreshOracle();

  await withdrawAll(a, "traderA");
  await withdrawAll(b, "traderB");
  await waitFor(async () => (await accountProjection(a.address)).collateral === "0", "trader A withdrawal projection");
  await waitFor(async () => (await accountProjection(b.address)).collateral === "0", "trader B withdrawal projection");
  const reconcile = await json(`${relayUrl}/v1/reconcile`);
  if (reconcile.mismatches?.length) throw new Error(`reconciliation mismatches: ${JSON.stringify(reconcile.mismatches)}`);
  if (!(await vault(provider).isSolvent())) throw new Error("vault is insolvent");
  report.reconcile = reconcile;
  report.finalCollateral = { traderA: "0", traderB: "0" };
  report.status = "passed";
} finally {
  if (riskChanged) {
    await sent(await risk.setConfig(marketId, tupleRisk(originalRisk), { ...gas, gasLimit: 180_000n }));
  }
}

console.log(JSON.stringify(report, null, 2));

async function loadOrCreateTraders() {
  const dir = resolve(runtime, "keystores");
  const envPath = resolve(runtime, "e2e-traders.env");
  try {
    const values = await readEnv(envPath);
    return [
      await decrypt(values.TRADER_A_KEYSTORE_PATH, values.TRADER_A_KEYSTORE_PASSWORD),
      await decrypt(values.TRADER_B_KEYSTORE_PATH, values.TRADER_B_KEYSTORE_PASSWORD),
    ];
  } catch {
    await mkdir(dir, { recursive: true });
    const wallets = [Wallet.createRandom(), Wallet.createRandom()];
    const passwords = [randomBytes(48).toString("base64url"), randomBytes(48).toString("base64url")];
    const paths = [resolve(dir, "e2e-trader-a.json"), resolve(dir, "e2e-trader-b.json")];
    await Promise.all(wallets.map(async (wallet, index) => writeFile(paths[index], await wallet.encrypt(passwords[index]), { mode: 0o600 })));
    await writeFile(envPath, [
      `TRADER_A_KEYSTORE_PATH=${paths[0]}`,
      `TRADER_A_KEYSTORE_PASSWORD=${passwords[0]}`,
      `TRADER_A_ADDRESS=${wallets[0].address}`,
      `TRADER_B_KEYSTORE_PATH=${paths[1]}`,
      `TRADER_B_KEYSTORE_PASSWORD=${passwords[1]}`,
      `TRADER_B_ADDRESS=${wallets[1].address}`,
      "",
    ].join("\n"), { mode: 0o600 });
    return wallets;
  }
}

async function ensureFunding(signer, recipient, target, label) {
  const current = await provider.getBalance(recipient);
  if (current >= target) return;
  report.transactions[label] = await sent(await signer.sendTransaction({ to: recipient, value: target - current, ...gas, gasLimit: 30_000n }));
}

async function deposit(signer, amount, label) {
  const existing = await vault(provider).collateralOf(signer.address);
  if (existing >= amount) return;
  report.transactions[`${label}Approve`] = await sent(await erc20(signer).approve(vaultAddress, amount, { ...gas, gasLimit: 100_000n }));
  report.transactions[`${label}Deposit`] = await sent(await vault(signer).deposit(amount, { ...gas, gasLimit: 160_000n }));
}

async function withdrawAll(signer, label) {
  const amount = await vault(provider).collateralOf(signer.address);
  if (!amount) return;
  report.transactions[`${label}Withdraw`] = await sent(await vault(signer).withdraw(amount, signer.address, { ...gas, gasLimit: 160_000n }));
}

async function publishFreshOracle() {
  const current = await oracle.getPrice(marketId);
  const timestamp = Math.floor(Date.now() / 1_000);
  report.transactions[`oracleSequence${current[3] + 1n}`] = await sent(await oracle.publish(
    marketId,
    current[0] || 60_000_000_000_000_000_000_000n,
    timestamp,
    10_000_000_000_000_000_000n,
    current[3] + 1n,
    { ...gas, gasLimit: 140_000n },
  ));
}

async function signedOrder(signer, quantity, limitPrice, nonce, reduceOnly) {
  const expiry = Math.floor(Date.now() / 1_000) + 300;
  const order = {
    account: signer.address,
    marketId,
    quantity,
    limitPrice,
    nonce,
    expiry,
    maxFeeRate: 500_000_000_000_000n,
    reduceOnly,
    clientOrderId: `0x${randomBytes(32).toString("hex")}`,
  };
  const signature = await signer.signTypedData(
    { name: "Templars Exchange", version: "1", chainId, verifyingContract: engineAddress },
    { Order: [
      { name: "account", type: "address" }, { name: "marketId", type: "bytes32" },
      { name: "quantity", type: "int256" }, { name: "limitPrice", type: "uint256" },
      { name: "nonce", type: "uint256" }, { name: "expiry", type: "uint256" },
      { name: "maxFeeRate", type: "uint256" }, { name: "reduceOnly", type: "bool" },
      { name: "clientOrderId", type: "bytes32" },
    ] },
    order,
  );
  return Object.fromEntries(Object.entries({ ...order, signature }).map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : value]));
}

async function place(order) {
  const response = await fetch(`${matcherUrl}/v1/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) });
  const body = await response.text();
  if (!response.ok) throw new Error(`matcher ${response.status}: ${body}`);
  return JSON.parse(body);
}

async function waitForPositions(aSize, bSize, label) {
  await waitFor(async () => {
    const [pa, pb] = await Promise.all([ledger.getPosition(a.address, marketId), ledger.getPosition(b.address, marketId)]);
    return pa.size === aSize && pb.size === bSize;
  }, label, 40_000);
}

async function waitFor(check, label, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function accountProjection(address) { return json(`${relayUrl}/v1/accounts/${address}`); }
async function json(url) { const response = await fetch(url); if (!response.ok) throw new Error(`${url} returned ${response.status}`); return response.json(); }
async function sent(tx) { const receipt = await tx.wait(1); if (receipt.status !== 1) throw new Error(`transaction failed: ${tx.hash}`); return tx.hash; }
async function decrypt(path, password) { return Wallet.fromEncryptedJson(await readFile(path, "utf8"), password); }
async function readEnv(path) { return Object.fromEntries((await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2))); }
function required(name) { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; }
function tupleRisk(config) { return {
  initialMarginRate: config.initialMarginRate, maintenanceMarginRate: config.maintenanceMarginRate,
  liquidationFeeRate: config.liquidationFeeRate, maxOpenInterest: config.maxOpenInterest,
  maxPositionSize: config.maxPositionSize, maxPriceDeviation: config.maxPriceDeviation,
  maxOracleAge: config.maxOracleAge, maxFundingRate: config.maxFundingRate,
  minOrderNotional: config.minOrderNotional,
}; }
