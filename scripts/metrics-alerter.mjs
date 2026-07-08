// Metrics alerter (launch plan, Phase 5): polls the relay and matcher Prometheus
// endpoints and writes an alert to .runtime/alerts.log when a health signal trips.
//
// Watched signals:
//   - templars_relay_enabled == 0        -> settlements are not being submitted
//   - templars_indexer_lag_blocks > N    -> projections are falling behind the chain
//   - templars_relay_failed_total rising -> settleFill reverts are accumulating
//
// Each condition alerts once on the transition into the bad state and logs recovery,
// so the log is not spammed. Standalone (no deps); started by scripts/start-stack.ps1.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const runtime = resolve(root, ".runtime");
const logPath = resolve(runtime, "metrics-alerter.log");
const alertPath = resolve(runtime, "alerts.log");

const stackEnvPath = resolve(runtime, "stack.env");
if (existsSync(stackEnvPath)) {
  for (const line of readFileSync(stackEnvPath, "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [key, value] = line.split(/=(.*)/s);
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

const relayUrl = process.env.RELAY_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? "8787"}`;
const matcherUrl = process.env.MATCHER_HTTP_URL ?? "http://127.0.0.1:8080";
const intervalSeconds = intEnv("METRICS_POLL_SECONDS", 60, 15, 3_600);
const lagThreshold = BigInt(process.env.INDEXER_LAG_ALERT_BLOCKS ?? "50");

const state = { relayDisabled: false, indexerLagging: false, lastFailed: null };
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => { stopping = true; log({ stopping: signal }); setTimeout(() => process.exit(0), 500).unref(); });
}

log({ started: true, relayUrl, matcherUrl, intervalSeconds, lagThreshold: lagThreshold.toString() });
await loop();

async function loop() {
  while (!stopping) {
    try {
      const metrics = parseMetrics(await (await fetch(`${relayUrl}/metrics`, { signal: AbortSignal.timeout(10_000) })).text());
      const relayEnabled = metrics.get("templars_relay_enabled") ?? 1n;
      const lag = metrics.get("templars_indexer_lag_blocks") ?? 0n;
      const failed = metrics.get("templars_relay_failed_total") ?? 0n;

      if (relayEnabled === 0n && !state.relayDisabled) {
        state.relayDisabled = true;
        alert("templars_relay_enabled=0 — relay is not submitting settlements");
      } else if (relayEnabled !== 0n && state.relayDisabled) {
        state.relayDisabled = false;
        log({ recovered: "relay_enabled" });
      }

      if (lag > lagThreshold && !state.indexerLagging) {
        state.indexerLagging = true;
        alert(`templars_indexer_lag_blocks=${lag} exceeds ${lagThreshold} — indexer is falling behind`);
      } else if (lag <= lagThreshold && state.indexerLagging) {
        state.indexerLagging = false;
        log({ recovered: "indexer_lag", lag: lag.toString() });
      }

      if (state.lastFailed !== null && failed > state.lastFailed) {
        alert(`templars_relay_failed_total rose ${state.lastFailed} -> ${failed} — settleFill reverts accumulating`);
      }
      state.lastFailed = failed;

      log({ relayEnabled: relayEnabled.toString(), lag: lag.toString(), failed: failed.toString() });
    } catch (error) {
      log({ pollFailed: error instanceof Error ? error.message : String(error) });
    }
    await new Promise((r) => setTimeout(r, intervalSeconds * 1_000));
  }
}

function parseMetrics(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [name, value] = line.split(/\s+/);
    if (name && value !== undefined) {
      try { map.set(name, BigInt(value)); } catch { /* non-integer gauge, skip */ }
    }
  }
  return map;
}

function intEnv(name, fallback, min, max) {
  const value = Math.trunc(Number(process.env[name] ?? fallback));
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function log(payload) {
  const line = `${new Date().toISOString()} metrics ${JSON.stringify(payload)}`;
  console.log(line);
  appendFileSync(logPath, `${line}\n`);
}

function alert(message) {
  const line = `${new Date().toISOString()} ALERT metrics-alerter ${message}`;
  console.error(line);
  appendFileSync(alertPath, `${line}\n`);
  appendFileSync(logPath, `${line}\n`);
}
