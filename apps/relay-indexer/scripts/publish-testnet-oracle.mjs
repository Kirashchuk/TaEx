import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet, parseUnits } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const oracleAddress = required("ORACLE_ADAPTER_ADDRESS");
const marketId = "0x4254432d50455250000000000000000000000000000000000000000000000000";
const provider = new JsonRpcProvider(rpcUrl, 5_042_002, { staticNetwork: true });
if ((await provider.getNetwork()).chainId !== 5_042_002n) throw new Error("refusing oracle publish outside Arc Testnet");

const deployerEnv = await readEnv(resolve(runtime, "deployer.env"));
const password = (await readFile(deployerEnv.DEPLOYER_PASSWORD_FILE, "utf8")).trim();
const signer = (await Wallet.fromEncryptedJson(await readFile(deployerEnv.DEPLOYER_KEYSTORE_PATH, "utf8"), password)).connect(provider);
const oracle = new Contract(oracleAddress, [
  "function getPrice(bytes32) view returns (uint256,uint256,uint256,uint256)",
  "function publish(bytes32,uint256,uint256,uint256,uint256)",
], signer);
const current = await oracle.getPrice(marketId);
const price = parseUnits(process.env.BTC_PRICE_USD ?? "60000", 18);
const sequence = current[3] + 1n;
const publishTime = Math.floor(Date.now() / 1_000);
const tx = await oracle.publish(marketId, price, publishTime, 10_000_000_000_000_000_000n, sequence, {
  gasPrice: BigInt(process.env.ORACLE_GAS_PRICE_WEI ?? "21000000000"),
  gasLimit: BigInt(process.env.ORACLE_GAS_LIMIT ?? "140000"),
});
const receipt = await tx.wait(1);
if (receipt.status !== 1) throw new Error(`oracle transaction failed: ${tx.hash}`);
console.log(JSON.stringify({ publisher: signer.address, price: price.toString(), publishTime, sequence: sequence.toString(), transactionHash: tx.hash }));

async function readEnv(path) { return Object.fromEntries((await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2))); }
function required(name) { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; }
