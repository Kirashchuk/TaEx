// Supervisor for the live Pyth oracle publisher (apps/relay-indexer/scripts/publish-live-oracle.mjs).
//
// Responsibilities (launch plan, Phase 0):
// - restart the publisher automatically on crashes (network hiccups, Hermes timeouts) with backoff;
// - keep a timestamped publication log at .runtime/oracle-supervisor.log;
// - stop permanently — no restart — when the publisher exits with code 2 (balance below
//   ORACLE_MIN_BALANCE_WEI), so the last gas is preserved for relay settleFill;
// - watch the relay wallet balance and append alerts to .runtime/alerts.log (the oracle does not
//   spend relay gas, but a starving relay means settlements will stall).
//
// Environment comes from .runtime/stack.env when present; ORACLE_* vars override per run.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const logPath = resolve(runtime, "oracle-supervisor.log");
const alertPath = resolve(runtime, "alerts.log");
const publisher = resolve(root, "apps", "relay-indexer", "scripts", "publish-live-oracle.mjs");

const stackEnvPath = resolve(runtime, "stack.env");
if (existsSync(stackEnvPath)) {
  for (const line of readFileSync(stackEnvPath, "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [key, value] = line.split(/=(.*)/s);
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

// Default the publisher stop threshold to 0.05 USDC (publish-live-oracle's own default of
// 0.001 USDC would burn the deployer down to dust before stopping).
process.env.ORACLE_MIN_BALANCE_WEI ??= "50000000000000000";
const rpcUrl = process.env.ARC_TESTNET_RPC_URL ?? "https://rpc.testnet.arc.network";
const relayMinWei = BigInt(process.env.RELAY_MIN_BALANCE_WEI ?? "50000000000000000");
const relayCheckSeconds = Number(process.env.RELAY_BALANCE_CHECK_SECONDS ?? "300");
const maxBackoffMs = 5 * 60_000;

let child = null;
let stopping = false;
let backoffMs = 5_000;

log("supervisor", {
  started: true,
  publisher,
  oracleMinBalanceWei: process.env.ORACLE_MIN_BALANCE_WEI,
  relayMinBalanceWei: relayMinWei.toString(),
  intervalSeconds: process.env.ORACLE_INTERVAL_SECONDS ?? "25",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    log("supervisor", { stopping: signal });
    child?.kill();
    setTimeout(() => process.exit(0), 2_000).unref();
  });
}

void watchRelayBalance();
runPublisher();

function runPublisher() {
  if (stopping) return;
  const startedAt = Date.now();
  child = spawn(process.execPath, [publisher], { cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  log("supervisor", { publisherStarted: child.pid });
  child.stdout.on("data", (chunk) => forwardLines("publish", chunk));
  child.stderr.on("data", (chunk) => forwardLines("publisher-error", chunk));
  child.on("exit", (code) => {
    child = null;
    if (stopping) return;
    if (code === 2) {
      alert("oracle stopped: publisher balance below ORACLE_MIN_BALANCE_WEI — refill gas (docs/runbooks/gas-refill.md) and restart");
      process.exit(2);
    }
    if (Date.now() - startedAt > 120_000) backoffMs = 5_000; // ran long enough — reset backoff
    log("supervisor", { publisherExited: code, restartInMs: backoffMs });
    setTimeout(runPublisher, backoffMs);
    backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
  });
}

async function watchRelayBalance() {
  let keystoreAddress;
  try {
    const keystore = JSON.parse(await readFile(resolve(runtime, "keystores", "relay.json"), "utf8"));
    keystoreAddress = `0x${keystore.address}`;
  } catch (error) {
    log("supervisor", { relayWatchDisabled: error instanceof Error ? error.message : "unknown" });
    return;
  }
  let alerted = false;
  while (!stopping) {
    try {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [keystoreAddress, "latest"] }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.json();
      if (body.error) throw new Error(body.error.message);
      const balance = BigInt(body.result);
      if (balance < relayMinWei && !alerted) {
        alerted = true;
        alert(`relay wallet ${keystoreAddress} balance ${balance} wei below RELAY_MIN_BALANCE_WEI ${relayMinWei} — settleFill will stall; refill gas`);
      } else if (balance >= relayMinWei && alerted) {
        alerted = false;
        log("supervisor", { relayBalanceRecovered: balance.toString() });
      }
    } catch (error) {
      log("supervisor", { relayBalanceCheckFailed: error instanceof Error ? error.message : "unknown" });
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, relayCheckSeconds * 1_000));
  }
}

function forwardLines(kind, chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (line.trim()) log(kind, line.trim());
  }
}

function log(kind, payload) {
  const line = `${new Date().toISOString()} ${kind} ${typeof payload === "string" ? payload : JSON.stringify(payload)}`;
  console.log(line);
  appendFileSync(logPath, `${line}\n`);
}

function alert(message) {
  const line = `${new Date().toISOString()} ALERT oracle-supervisor ${message}`;
  console.error(line);
  appendFileSync(alertPath, `${line}\n`);
  appendFileSync(logPath, `${line}\n`);
}
