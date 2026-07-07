// One-shot admin action: grant KEEPER_ROLE on the SettlementEngine to the keeper wallet
// and fund it with starting gas from the deployer.
//
// IMPORTANT: the deployer nonce is shared with the oracle publisher — stop the oracle
// (scripts/stop-stack.ps1 or kill the supervisor) before running this.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const engineAddress = required("SETTLEMENT_ENGINE_ADDRESS");
const fundWei = BigInt(process.env.KEEPER_FUND_WEI ?? "30000000000000000"); // 0.03 USDC
const gas = { gasPrice: BigInt(process.env.ADMIN_GAS_PRICE_WEI ?? "21000000000") };

const provider = new JsonRpcProvider(rpcUrl, 5_042_002, { staticNetwork: true });
const deployerEnv = await readEnv(resolve(runtime, "deployer.env"));
const keeperEnv = await readEnv(resolve(runtime, "keeper.env"));
const password = (await readFile(deployerEnv.DEPLOYER_PASSWORD_FILE, "utf8")).trim();
const deployer = (await Wallet.fromEncryptedJson(await readFile(deployerEnv.DEPLOYER_KEYSTORE_PATH, "utf8"), password)).connect(provider);
const keeperAddress = keeperEnv.KEEPER_ADDRESS;
if (!keeperAddress) throw new Error("run create-keeper-wallet.mjs first");

const engine = new Contract(engineAddress, [
  "function KEEPER_ROLE() view returns (bytes32)",
  "function hasRole(bytes32,address) view returns (bool)",
  "function grantRole(bytes32,address)",
], deployer);

const role = await engine.KEEPER_ROLE();
const report = { keeper: keeperAddress, engine: engineAddress, transactions: {} };

if (await engine.hasRole(role, keeperAddress)) {
  report.role = "already granted";
} else {
  const tx = await engine.grantRole(role, keeperAddress, { ...gas, gasLimit: 120_000n });
  const receipt = await tx.wait(1);
  if (receipt.status !== 1) throw new Error(`grantRole failed: ${tx.hash}`);
  report.transactions.grantRole = tx.hash;
  report.role = "granted";
}

const balance = await provider.getBalance(keeperAddress);
if (balance >= fundWei) {
  report.funding = `already funded (${balance} wei)`;
} else {
  const amount = fundWei - balance;
  const tx = await deployer.sendTransaction({ to: keeperAddress, value: amount, ...gas, gasLimit: 30_000n });
  const receipt = await tx.wait(1);
  if (receipt.status !== 1) throw new Error(`funding transfer failed: ${tx.hash}`);
  report.transactions.fund = tx.hash;
  report.funding = `sent ${amount} wei`;
}

report.keeperBalanceWei = (await provider.getBalance(keeperAddress)).toString();
report.deployerBalanceWei = (await provider.getBalance(deployer.address)).toString();
console.log(JSON.stringify(report, null, 2));

async function readEnv(path) { return Object.fromEntries((await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2))); }
function required(name) { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; }
