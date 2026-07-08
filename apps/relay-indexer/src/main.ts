import { serve } from "@hono/node-server";
import { ARC_CHAIN_ID, BTC_PERP_MARKET_ID, ledgerAbi, oracleAbi, riskConfigAbi, vaultAbi } from "@templars/shared";
import { Hono } from "hono";
import { getAddress } from "viem";
import { loadConfig } from "./config.js";
import { database, migrate, rebuild } from "./database.js";
import { Indexer } from "./indexer.js";
import { Relay } from "./relay.js";

const config = loadConfig();
const db = database(config.databaseUrl);
await migrate(db);
const indexer = new Indexer(config, db);
const relay = new Relay(config, db);
const relayEnabled = await relay.initialize();
const abort = new AbortController();
void indexer.run(abort.signal);
relay.run(abort.signal);
void publishRiskSnapshots(abort.signal);

const app = new Hono();
app.get("/health", (c) => c.json({ status: "ok", relayEnabled }));
app.get("/metrics", async (c) => {
  const [latest, cursor, failed] = await Promise.all([
    indexer.client.getBlockNumber(),
    db.query<{ block_number: string }>("SELECT block_number FROM indexer_cursor WHERE chain_id=$1", [ARC_CHAIN_ID]),
    db.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM relay_transactions WHERE status='failed'"),
  ]);
  const indexed = BigInt(cursor.rows[0]?.block_number ?? 0);
  const lag = latest > indexed ? latest - indexed : 0n;
  return c.text(
    `# TYPE templars_indexer_lag_blocks gauge\ntemplars_indexer_lag_blocks ${lag}\n` +
    `# TYPE templars_relay_failed_total gauge\ntemplars_relay_failed_total ${failed.rows[0]?.count ?? "0"}\n` +
    `# TYPE templars_relay_enabled gauge\ntemplars_relay_enabled ${relayEnabled ? 1 : 0}\n`,
    200,
    { "content-type": "text/plain; version=0.0.4" },
  );
});
app.get("/ready", async (c) => {
  const [chainId, cursor] = await Promise.all([
    indexer.client.getChainId(),
    db.query("SELECT block_number,block_hash FROM indexer_cursor WHERE chain_id=$1", [ARC_CHAIN_ID]),
  ]);
  return c.json({ ready: chainId === ARC_CHAIN_ID && cursor.rowCount === 1, chainId, cursor: cursor.rows[0] });
});
app.get("/v1/market", async (c) => {
  const [oracle, riskConfig, openInterest] = await Promise.all([
    indexer.client.readContract({ address: config.oracleAdapter, abi: oracleAbi, functionName: "getPrice", args: [BTC_PERP_MARKET_ID] }),
    indexer.client.readContract({ address: config.riskConfig, abi: riskConfigAbi, functionName: "getConfig", args: [BTC_PERP_MARKET_ID] }),
    db.query<{ oi: string | null }>("SELECT SUM(ABS(size))::text AS oi FROM position_projection"),
  ]);
  return c.json({
    marketId: BTC_PERP_MARKET_ID,
    markPrice: oracle[0].toString(),
    publishTime: Number(oracle[1]),
    initialMarginRate: riskConfig.initialMarginRate.toString(),
    maintenanceMarginRate: riskConfig.maintenanceMarginRate.toString(),
    openInterest: openInterest.rows[0]?.oi ?? "0",
  });
});
app.get("/v1/fills", async (c) => {
  const account = c.req.query("account");
  const base =
    "SELECT f.*, rt.status AS settlement_status, rt.updated_at AS settled_at " +
    "FROM fills f LEFT JOIN relay_transactions rt ON rt.fill_id = f.fill_id";
  const result = account
    ? await db.query(`${base} WHERE f.maker=$1 OR f.taker=$1 ORDER BY f.block_number DESC LIMIT 100`, [getAddress(account).toLowerCase()])
    : await db.query(`${base} ORDER BY f.block_number DESC LIMIT 100`);
  return c.json(result.rows);
});
app.get("/v1/accounts", async (c) => {
  const rows = await db.query<{ account: string; size: string | null; balance: string | null }>(
    `SELECT c.account, p.size, c.balance FROM collateral_projection c
     LEFT JOIN position_projection p ON p.account = c.account AND p.market_id = $1
     UNION
     SELECT p.account, p.size, c.balance FROM position_projection p
     LEFT JOIN collateral_projection c ON c.account = p.account
     WHERE p.market_id = $1`,
    [BTC_PERP_MARKET_ID],
  );
  return c.json(rows.rows.map((row) => ({ account: row.account, size: row.size ?? "0", collateral: row.balance ?? "0" })));
});
app.get("/v1/accounts/:address", async (c) => {
  const address = getAddress(c.req.param("address"));
  const [collateral, positions] = await Promise.all([
    db.query("SELECT balance FROM collateral_projection WHERE account=$1", [address.toLowerCase()]),
    db.query("SELECT * FROM position_projection WHERE account=$1", [address.toLowerCase()]),
  ]);
  return c.json({ address, collateral: collateral.rows[0]?.balance ?? "0", positions: positions.rows });
});
app.get("/v1/transactions/:fillId", async (c) => {
  const result = await db.query("SELECT * FROM relay_transactions WHERE fill_id=$1", [c.req.param("fillId")]);
  return result.rowCount ? c.json(result.rows[0]) : c.json({ error: "not found" }, 404);
});
app.post("/v1/admin/rebuild", async (c) => {
  if (c.req.header("authorization") !== `Bearer ${config.riskApiToken}`) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await rebuild(db, ARC_CHAIN_ID, config.deploymentBlock);
  return c.json({ rebuilt: true }, 202);
});
app.get("/v1/reconcile", async (c) => {
  const accounts = await db.query<{ account: string; balance: string }>("SELECT account,balance FROM collateral_projection");
  const mismatches: unknown[] = [];
  for (const row of accounts.rows) {
    const onchain = await indexer.client.readContract({ address: config.collateralVault, abi: vaultAbi, functionName: "collateralOf", args: [getAddress(row.account)] });
    if (onchain.toString() !== row.balance) mismatches.push({ account: row.account, field: "collateral", projected: row.balance, onchain: onchain.toString() });
    const projected = await db.query<{ size: string; entry_price: string }>("SELECT size,entry_price FROM position_projection WHERE account=$1 AND market_id=$2", [row.account, BTC_PERP_MARKET_ID]);
    const position = await indexer.client.readContract({ address: config.positionLedger, abi: ledgerAbi, functionName: "getPosition", args: [getAddress(row.account), BTC_PERP_MARKET_ID] });
    if ((projected.rows[0]?.size ?? "0") !== position.size.toString()) mismatches.push({ account: row.account, field: "position.size", projected: projected.rows[0]?.size ?? "0", onchain: position.size.toString() });
  }
  return c.json({ ok: mismatches.length === 0, mismatches });
});

// Exposure invariant (docs/threat-model.md): the relay API stays on loopback; the LAN
// reaches it only through the web proxy. Override with API_HOST for controlled setups.
const server = serve({ fetch: app.fetch, port: config.apiPort, hostname: process.env.API_HOST ?? "127.0.0.1" });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    abort.abort();
    server.close(() => void db.end());
  });
}

async function publishRiskSnapshots(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      const accounts = await db.query<{ account: string }>(
        "SELECT account FROM collateral_projection UNION SELECT account FROM position_projection",
      );
      const oracle = await indexer.client.readContract({
        address: config.oracleAdapter,
        abi: oracleAbi,
        functionName: "getPrice",
        args: [BTC_PERP_MARKET_ID],
      });
      const riskConfig = await indexer.client.readContract({
        address: config.riskConfig,
        abi: riskConfigAbi,
        functionName: "getConfig",
        args: [BTC_PERP_MARKET_ID],
      });
      const nowSeconds = Math.floor(Date.now() / 1_000);
      for (const row of accounts.rows) {
        const account = getAddress(row.account);
        const [collateral, position, delegations] = await Promise.all([
          indexer.client.readContract({ address: config.collateralVault, abi: vaultAbi, functionName: "collateralOf", args: [account] }),
          indexer.client.readContract({ address: config.positionLedger, abi: ledgerAbi, functionName: "getPosition", args: [account, BTC_PERP_MARKET_ID] }),
          db.query<{ signer: string }>(
            "SELECT signer FROM signer_delegations WHERE account=$1 AND expiry >= $2",
            [account.toLowerCase(), nowSeconds],
          ),
        ]);
        const response = await fetch(`${config.matcherHttpUrl}/v1/risk/${account}`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.riskApiToken}`, "content-type": "application/json" },
          body: JSON.stringify({
            collateralUsdc: collateral.toString(),
            positionSize: position.size.toString(),
            markPrice: oracle[0].toString(),
            initialMarginRate: riskConfig.initialMarginRate.toString(),
            updatedAt: Number(oracle[1]),
            approvedSigners: delegations.rows.map((delegation) => delegation.signer),
          }),
          signal,
        });
        if (!response.ok) throw new Error(`matcher risk update returned ${response.status}`);
      }
    } catch (error) {
      if (!signal.aborted) console.error("risk snapshot publication failed", error instanceof Error ? error.message : "unknown error");
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}
