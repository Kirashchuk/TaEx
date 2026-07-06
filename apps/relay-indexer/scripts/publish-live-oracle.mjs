import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const oracleAddress = required("ORACLE_ADAPTER_ADDRESS");
const marketId = "0x4254432d50455250000000000000000000000000000000000000000000000000";
const hermesUrl = process.env.PYTH_HERMES_URL ?? "https://hermes.pyth.network";
const btcUsdFeedId = process.env.PYTH_BTC_USD_FEED_ID ?? "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
const intervalSeconds = clampInt(process.env.ORACLE_INTERVAL_SECONDS ?? "25", 10, 3600);
const maxSourceAgeSeconds = clampInt(process.env.ORACLE_MAX_SOURCE_AGE_SECONDS ?? "60", 5, 600);
const minPublisherBalanceWei = BigInt(process.env.ORACLE_MIN_BALANCE_WEI ?? "1000000000000000");
const once = process.argv.includes("--once");

const provider = new JsonRpcProvider(rpcUrl, 5_042_002, { staticNetwork: true });
if ((await provider.getNetwork()).chainId !== 5_042_002n) throw new Error("refusing oracle publish outside Arc Testnet");

const deployerEnv = await readEnv(resolve(runtime, "deployer.env"));
const password = (await readFile(deployerEnv.DEPLOYER_PASSWORD_FILE, "utf8")).trim();
const signer = (await Wallet.fromEncryptedJson(await readFile(deployerEnv.DEPLOYER_KEYSTORE_PATH, "utf8"), password)).connect(provider);
const oracle = new Contract(oracleAddress, [
  "function getPrice(bytes32) view returns (uint256,uint256,uint256,uint256)",
  "function publish(bytes32,uint256,uint256,uint256,uint256)",
], signer);

do {
  const balance = await provider.getBalance(signer.address);
  if (balance < minPublisherBalanceWei) {
    console.error(JSON.stringify({ stopped: "publisher balance below ORACLE_MIN_BALANCE_WEI", balance: balance.toString() }));
    process.exit(2);
  }
  const { price, conf, sourcePublishTime } = await fetchPythBtcUsd();
  const sourceAge = Math.floor(Date.now() / 1_000) - sourcePublishTime;
  if (sourceAge > maxSourceAgeSeconds) throw new Error(`Pyth price too old: ${sourceAge}s`);
  const current = await oracle.getPrice(marketId);
  const sequence = current[3] + 1n;
  const publishTime = Math.floor(Date.now() / 1_000);
  // eth_estimateGas on the Arc RPC simulates with a very large default gas
  // limit and rejects low-balance publishers, so use a fixed limit instead.
  const gasPrice = BigInt(process.env.ORACLE_GAS_PRICE_WEI ?? "20400000000");
  const tx = await oracle.publish(marketId, price, publishTime, conf, sequence, {
    gasPrice,
    gasLimit: BigInt(process.env.ORACLE_GAS_LIMIT ?? "60000"),
  });
  const receipt = await tx.wait(1);
  if (receipt.status !== 1) throw new Error(`oracle transaction failed: ${tx.hash}`);
  console.log(JSON.stringify({
    source: "pyth-hermes", publisher: signer.address, priceUsd18: price.toString(), confUsd18: conf.toString(),
    sourceAgeSeconds: sourceAge, sequence: sequence.toString(), gasUsed: receipt.gasUsed.toString(), transactionHash: tx.hash,
  }));
  if (!once) await new Promise((resolveDelay) => setTimeout(resolveDelay, intervalSeconds * 1_000));
} while (!once);

async function fetchPythBtcUsd() {
  const url = `${hermesUrl}/v2/updates/price/latest?ids[]=0x${btcUsdFeedId}&parsed=true`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Hermes returned ${response.status}`);
  const body = await response.json();
  const parsed = body?.parsed?.[0]?.price;
  if (!parsed?.price || parsed.expo === undefined) throw new Error("unexpected Hermes payload");
  return {
    price: scaleToWad(BigInt(parsed.price), parsed.expo),
    conf: scaleToWad(BigInt(parsed.conf ?? "0"), parsed.expo),
    sourcePublishTime: Number(parsed.publish_time),
  };
}

function scaleToWad(value, expo) {
  const shift = 18 + expo;
  if (shift >= 0) return value * 10n ** BigInt(shift);
  return value / 10n ** BigInt(-shift);
}

function clampInt(raw, min, max) { const value = Math.trunc(Number(raw)); if (!Number.isFinite(value)) throw new Error(`invalid integer: ${raw}`); return Math.min(max, Math.max(min, value)); }
async function readEnv(path) { return Object.fromEntries((await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2))); }
function required(name) { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; }
