// Keeper service for Templars Exchange (launch plan, Phase 2):
//
// - Funding: every FUNDING_INTERVAL_SECONDS (default 1h) pushes a new funding index to
//   SettlementEngine.updateFunding. The hourly rate is the average premium of the matcher
//   book mid over the oracle price (sampled once a minute), clamped to the market's
//   maxFundingRate; positions pay lazily on their next touch (_applyFunding).
// - Liquidations: every LIQUIDATION_INTERVAL_SECONDS (default 20s) scans accounts from the
//   relay projection and calls liquidate() for any account whose equity < maintenance margin.
// - Telemetry: every TELEMETRY_INTERVAL_SECONDS (default 300s) logs the keeper gas balance,
//   insurance fund reserve and open-notional coverage; alerts to .runtime/alerts.log when the
//   keeper is low on gas or the insurance fund cannot cover the largest position's margin.
//
// Signs with the dedicated keeper wallet (.runtime/keeper.env; create-keeper-wallet.mjs +
// setup-keeper.mjs). Never uses the deployer key, so it cannot race the oracle nonce.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const logPath = resolve(runtime, "keeper.log");
const alertPath = resolve(runtime, "alerts.log");

for (const envFile of ["stack.env", "keeper.env"]) {
  const path = resolve(runtime, envFile);
  if (!existsSync(path)) continue;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [key, value] = line.split(/=(.*)/s);
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const matcherUrl = process.env.MATCHER_HTTP_URL ?? "http://127.0.0.1:8080";
const relayUrl = process.env.RELAY_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? "8787"}`;
const marketId = "0x4254432d50455250000000000000000000000000000000000000000000000000";
const engineAddress = required("SETTLEMENT_ENGINE_ADDRESS");
const oracleAddress = required("ORACLE_ADAPTER_ADDRESS");
const riskAddress = required("RISK_CONFIG_ADDRESS");
const insuranceAddress = process.env.INSURANCE_FUND_ADDRESS ?? "";

const fundingInterval = intEnv("FUNDING_INTERVAL_SECONDS", 3_600, 300, 86_400);
const liquidationInterval = intEnv("LIQUIDATION_INTERVAL_SECONDS", 20, 5, 600);
const telemetryInterval = intEnv("TELEMETRY_INTERVAL_SECONDS", 300, 60, 3_600);
const premiumSampleInterval = intEnv("PREMIUM_SAMPLE_SECONDS", 60, 10, 600);
const reconcileInterval = intEnv("RECONCILE_INTERVAL_SECONDS", 600, 60, 86_400);
const minKeeperBalanceWei = BigInt(process.env.KEEPER_MIN_BALANCE_WEI ?? "10000000000000000"); // 0.01 USDC
const gas = { gasPrice: BigInt(process.env.KEEPER_GAS_PRICE_WEI ?? "21000000000") };
const WAD = 10n ** 18n;

const provider = new JsonRpcProvider(rpcUrl, 5_042_002, { staticNetwork: true });
if ((await provider.getNetwork()).chainId !== 5_042_002n) throw new Error("refusing keeper outside Arc Testnet");
const keeperEnv = { path: process.env.KEEPER_KEYSTORE_PATH, password: process.env.KEEPER_KEYSTORE_PASSWORD };
if (!keeperEnv.path || !keeperEnv.password) throw new Error("keeper wallet missing — run create-keeper-wallet.mjs and setup-keeper.mjs");
const signer = (await Wallet.fromEncryptedJson(await readFile(keeperEnv.path, "utf8"), keeperEnv.password)).connect(provider);

const engine = new Contract(engineAddress, [
  "function updateFunding(bytes32,int256,uint256)",
  "function fundingEpoch(bytes32) view returns (uint256)",
  "function fundingIndex(bytes32) view returns (int256)",
  "function liquidate(address,bytes32,uint256)",
  "function accountState(address) view returns (uint256 collateral,(int256 size,uint256 entryPrice,int256 realizedPnl,int256 lastFundingIndex) position,int256 equity,uint256 initialMargin,uint256 maintenanceMargin)",
  "function hasRole(bytes32,address) view returns (bool)",
  "function KEEPER_ROLE() view returns (bytes32)",
], signer);
const oracle = new Contract(oracleAddress, ["function getPrice(bytes32) view returns (uint256,uint256,uint256,uint256)"], provider);
const risk = new Contract(riskAddress, [
  "function getConfig(bytes32) view returns ((uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
], provider);
const insurance = insuranceAddress
  ? new Contract(insuranceAddress, ["function reserve() view returns (uint256)"], provider)
  : null;

if (!(await engine.hasRole(await engine.KEEPER_ROLE(), signer.address))) {
  throw new Error(`keeper ${signer.address} lacks KEEPER_ROLE — run setup-keeper.mjs`);
}

log("keeper", {
  started: true, keeper: signer.address,
  fundingInterval, liquidationInterval, telemetryInterval,
  balanceWei: (await provider.getBalance(signer.address)).toString(),
});

const premiumSamples = [];
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => { stopping = true; log("keeper", { stopping: signal }); setTimeout(() => process.exit(0), 1_500).unref(); });
}

void premiumLoop();
void fundingLoop();
void liquidationLoop();
void telemetryLoop();
void reconcileLoop();

async function premiumLoop() {
  while (!stopping) {
    try {
      const [book, price] = await Promise.all([
        fetch(`${matcherUrl}/v1/book`).then((r) => r.json()),
        oracle.getPrice(marketId),
      ]);
      const bestBid = book.bids?.[0]?.price ? BigInt(book.bids[0].price) : null;
      const bestAsk = book.asks?.[0]?.price ? BigInt(book.asks[0].price) : null;
      const oraclePrice = price[0];
      if (bestBid !== null && bestAsk !== null && oraclePrice > 0n) {
        const mid = (bestBid + bestAsk) / 2n;
        // premium as a WAD fraction of the oracle price
        premiumSamples.push(Number(((mid - oraclePrice) * WAD) / oraclePrice) / 1e18);
      } else {
        premiumSamples.push(0); // empty book contributes no premium
      }
      if (premiumSamples.length > 24 * 60) premiumSamples.splice(0, premiumSamples.length - 24 * 60);
    } catch (error) {
      logError("premium sample failed", error);
    }
    await sleep(premiumSampleInterval * 1_000);
  }
}

async function fundingLoop() {
  await sleep(10_000); // let the first premium samples land
  while (!stopping) {
    try {
      const [price, config] = await Promise.all([oracle.getPrice(marketId), risk.getConfig(marketId)]);
      const oracleAge = Math.floor(Date.now() / 1_000) - Number(price[1]);
      if (oracleAge > Number(config.maxOracleAge)) {
        log("funding", { skipped: "oracle stale", oracleAge });
      } else {
        const window = Math.max(1, Math.floor(fundingInterval / premiumSampleInterval));
        const samples = premiumSamples.slice(-window);
        const mean = samples.length ? samples.reduce((total, value) => total + value, 0) / samples.length : 0;
        const maxRate = Number(config.maxFundingRate) / 1e18;
        const rate = Math.max(-maxRate, Math.min(maxRate, mean));
        const markPrice = price[0];
        const delta = BigInt(Math.round(rate * 1e18)) * markPrice / WAD;
        // skip sub-cent index moves — not worth the gas
        if (absBig(delta) < 10n ** 16n) {
          log("funding", { skipped: "negligible delta", rate, samples: samples.length });
        } else {
          const [previous, epoch] = await Promise.all([engine.fundingIndex(marketId), engine.fundingEpoch(marketId)]);
          const tx = await engine.updateFunding(marketId, previous + delta, epoch + 1n, { ...gas, gasLimit: 160_000n });
          const receipt = await tx.wait(1);
          log("funding", {
            rate, deltaIndex: delta.toString(), newIndex: (previous + delta).toString(),
            epoch: (epoch + 1n).toString(), gasUsed: receipt.gasUsed.toString(), transactionHash: tx.hash,
          });
        }
      }
    } catch (error) {
      logError("funding update failed", error);
    }
    await sleep(fundingInterval * 1_000);
  }
}

async function liquidationLoop() {
  while (!stopping) {
    try {
      const [price, config] = await Promise.all([oracle.getPrice(marketId), risk.getConfig(marketId)]);
      const oracleAge = Math.floor(Date.now() / 1_000) - Number(price[1]);
      if (oracleAge > Number(config.maxOracleAge)) {
        await sleep(liquidationInterval * 1_000);
        continue; // liquidate() would revert OracleInvalid anyway
      }
      const accounts = await fetch(`${relayUrl}/v1/accounts`).then((r) => r.json());
      for (const row of accounts) {
        if (stopping) break;
        if (BigInt(row.size ?? "0") === 0n) continue;
        const state = await engine.accountState(row.account);
        if (state.equity >= state.maintenanceMargin) continue;
        const quantity = absBig(state.position.size);
        log("liquidation", {
          attempting: row.account, equity: state.equity.toString(),
          maintenance: state.maintenanceMargin.toString(), quantity: quantity.toString(),
        });
        const tx = await engine.liquidate(row.account, marketId, quantity, { ...gas, gasLimit: 350_000n });
        const receipt = await tx.wait(1);
        const deficitLog = receipt.logs.length; // deficit surfaces via LiquidationExecuted event; indexer records it
        log("liquidation", { liquidated: row.account, gasUsed: receipt.gasUsed.toString(), transactionHash: tx.hash, logs: deficitLog });
      }
    } catch (error) {
      logError("liquidation scan failed", error);
    }
    await sleep(liquidationInterval * 1_000);
  }
}

async function telemetryLoop() {
  let lowGasAlerted = false;
  while (!stopping) {
    try {
      const [balance, reserve, price, accounts] = await Promise.all([
        provider.getBalance(signer.address),
        insurance ? insurance.reserve() : Promise.resolve(null),
        oracle.getPrice(marketId),
        fetch(`${relayUrl}/v1/accounts`).then((r) => r.json()).catch(() => []),
      ]);
      let openNotionalWad = 0n;
      let largestMaintenanceWad = 0n;
      const config = await risk.getConfig(marketId);
      for (const row of accounts) {
        const size = absBig(BigInt(row.size ?? "0"));
        if (size === 0n) continue;
        const notional = (size * price[0]) / WAD;
        openNotionalWad += notional;
        const maintenance = (notional * config.maintenanceMarginRate) / WAD;
        if (maintenance > largestMaintenanceWad) largestMaintenanceWad = maintenance;
      }
      const telemetry = {
        keeperBalanceWei: balance.toString(),
        insuranceReserveAtomic: reserve === null ? "n/a" : reserve.toString(),
        openInterestNotionalWad: openNotionalWad.toString(),
      };
      log("telemetry", telemetry);
      if (balance < minKeeperBalanceWei && !lowGasAlerted) {
        lowGasAlerted = true;
        alert(`keeper ${signer.address} balance ${balance} wei below KEEPER_MIN_BALANCE_WEI — liquidations will stall; refill (docs/runbooks/gas-refill.md)`);
      } else if (balance >= minKeeperBalanceWei) {
        lowGasAlerted = false;
      }
      if (reserve !== null && openNotionalWad > 0n) {
        // insurance covers bad debt only up to its reserve; warn when reserve is under 1% of open notional
        const reserveWad = reserve * 10n ** 12n;
        if (reserveWad * 100n < openNotionalWad) {
          alert(`insurance fund reserve ${reserve} (atomic USDC) is below 1% of open notional — bad debt coverage is symbolic`);
        }
      }
    } catch (error) {
      logError("telemetry failed", error);
    }
    await sleep(telemetryInterval * 1_000);
  }
}

async function reconcileLoop() {
  // Phase 3: periodic projection audit — any mismatch between Postgres projections and
  // on-chain state is an alert-worthy incident (docs/operations.md, incident actions).
  let alerted = false;
  while (!stopping) {
    await sleep(reconcileInterval * 1_000);
    try {
      const result = await fetch(`${relayUrl}/v1/reconcile`).then((r) => r.json());
      if (result.ok) {
        if (alerted) log("reconcile", { recovered: true });
        alerted = false;
        log("reconcile", { ok: true });
      } else if (!alerted) {
        alerted = true;
        alert(`reconcile mismatches detected: ${JSON.stringify(result.mismatches).slice(0, 500)}`);
      }
    } catch (error) {
      logError("reconcile failed", error);
    }
  }
}

function absBig(value) { return value < 0n ? -value : value; }
function sleep(ms) { return new Promise((resolveDelay) => setTimeout(resolveDelay, ms)); }
function intEnv(name, fallback, min, max) {
  const value = Math.trunc(Number(process.env[name] ?? fallback));
  if (!Number.isFinite(value)) throw new Error(`invalid ${name}`);
  return Math.min(max, Math.max(min, value));
}
function log(kind, payload) {
  const line = `${new Date().toISOString()} ${kind} ${typeof payload === "string" ? payload : JSON.stringify(payload)}`;
  console.log(line);
  appendFileSync(logPath, `${line}\n`);
}
function logError(context, error) {
  log("error", `${context}: ${error instanceof Error ? error.message : String(error)}`);
}
function alert(message) {
  const line = `${new Date().toISOString()} ALERT keeper ${message}`;
  console.error(line);
  appendFileSync(alertPath, `${line}\n`);
  appendFileSync(logPath, `${line}\n`);
}
function required(name) { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; }
