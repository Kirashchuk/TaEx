import {
  ARC_CHAIN_ID,
  ledgerAbi,
  protocolAbi,
  signerRegistryAbi,
  vaultAbi,
} from "@templars/shared";
import {
  createPublicClient,
  decodeEventLog,
  http,
  type Abi,
  type Address,
  type Hex,
  type Log,
} from "viem";
import type { Config } from "./config.js";
import type { Database } from "./database.js";
import { rebuild } from "./database.js";
import { compareEvents, type OrderedEvent } from "./projection.js";

const addresses = (config: Config): Array<{ address: Address; abi: Abi }> => [
  { address: config.settlementEngine, abi: protocolAbi },
  { address: config.collateralVault, abi: vaultAbi },
  { address: config.positionLedger, abi: ledgerAbi },
  ...(config.signerRegistry ? [{ address: config.signerRegistry, abi: signerRegistryAbi as unknown as Abi }] : []),
];

export class Indexer {
  readonly client;
  private running = false;

  constructor(private readonly config: Config, private readonly db: Database) {
    this.client = createPublicClient({ transport: http(config.rpcUrl) });
  }

  async verifyOrRebuildCursor(): Promise<void> {
    const cursor = await this.db.query<{ block_number: string; block_hash: string }>(
      "SELECT block_number, block_hash FROM indexer_cursor WHERE chain_id=$1",
      [ARC_CHAIN_ID],
    );
    if (cursor.rowCount === 0) {
      await rebuild(this.db, ARC_CHAIN_ID, this.config.deploymentBlock);
      return;
    }
    const row = cursor.rows[0]!;
    if (!row.block_hash || BigInt(row.block_number) < this.config.deploymentBlock) return;
    const block = await this.client.getBlock({ blockNumber: BigInt(row.block_number) });
    if (block.hash.toLowerCase() !== row.block_hash.toLowerCase()) {
      // Arc has no committed-block reorgs; a mismatch is treated as projection/RPC corruption.
      await rebuild(this.db, ARC_CHAIN_ID, this.config.deploymentBlock);
    }
  }

  async syncOnce(): Promise<number> {
    const cursor = await this.db.query<{ block_number: string }>(
      "SELECT block_number FROM indexer_cursor WHERE chain_id=$1",
      [ARC_CHAIN_ID],
    );
    const from = cursor.rowCount ? BigInt(cursor.rows[0]!.block_number) + 1n : this.config.deploymentBlock;
    const latest = await this.client.getBlockNumber();
    if (from > latest) return 0;
    const to = from + 999n < latest ? from + 999n : latest;
    const ordered: OrderedEvent[] = [];
    for (const source of addresses(this.config)) {
      const logs = await this.client.getLogs({ address: source.address, fromBlock: from, toBlock: to });
      for (const log of logs) {
        const decoded = decodeAny(source.abi, log);
        if (decoded) ordered.push(decoded);
      }
    }
    ordered.sort(compareEvents);
    for (const event of ordered) await this.apply(event);
    const block = await this.client.getBlock({ blockNumber: to });
    await this.db.query(
      `INSERT INTO indexer_cursor(chain_id, block_number, block_hash) VALUES($1,$2,$3)
       ON CONFLICT(chain_id) DO UPDATE SET block_number=EXCLUDED.block_number, block_hash=EXCLUDED.block_hash`,
      [ARC_CHAIN_ID, to.toString(), block.hash],
    );
    return ordered.length;
  }

  async run(signal: AbortSignal): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.verifyOrRebuildCursor();
    while (!signal.aborted) {
      await this.syncOnce();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    this.running = false;
  }

  private async apply(event: OrderedEvent): Promise<void> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO processed_events(chain_id,transaction_hash,log_index,block_number,event_name,payload)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING 1`,
        [event.chainId, event.transactionHash, event.logIndex, event.blockNumber.toString(), event.eventName, json(event.args)],
      );
      if (inserted.rowCount === 0) {
        await client.query("ROLLBACK");
        return;
      }
      const a = event.args as Record<string, bigint | string | boolean>;
      switch (event.eventName) {
        case "Deposited":
          await collateralDelta(client, requiredString(a, "account"), requiredBigInt(a, "amount"));
          break;
        case "Withdrawn":
          await collateralDelta(client, requiredString(a, "account"), -requiredBigInt(a, "amount"));
          break;
        case "CollateralMoved":
          await collateralDelta(client, requiredString(a, "from"), -requiredBigInt(a, "amount"));
          await collateralDelta(client, requiredString(a, "to"), requiredBigInt(a, "amount"));
          break;
        case "PositionUpdated":
          await client.query(
            `INSERT INTO position_projection(account,market_id,size,entry_price,realized_pnl,last_funding_payment)
             VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(account,market_id) DO UPDATE SET
             size=EXCLUDED.size,entry_price=EXCLUDED.entry_price,realized_pnl=EXCLUDED.realized_pnl,
             last_funding_payment=EXCLUDED.last_funding_payment`,
            [String(a.account).toLowerCase(), a.marketId, String(a.size), String(a.entryPrice), String(a.realizedPnl), String(a.fundingPayment)],
          );
          break;
        case "FillSettled":
          await client.query(
            `INSERT INTO fills(fill_id,market_id,maker,taker,price,quantity,maker_fee,taker_fee,match_sequence,transaction_hash,block_number)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
            [a.fillId,a.marketId,String(a.maker).toLowerCase(),String(a.taker).toLowerCase(),String(a.price),String(a.quantity),String(a.makerFee),String(a.takerFee),String(a.matchSequence),event.transactionHash,event.blockNumber.toString()],
          );
          break;
        case "LiquidationExecuted":
          await client.query(
            `INSERT INTO liquidations(transaction_hash,log_index,account,market_id,quantity,price,deficit)
             VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
            [event.transactionHash,event.logIndex,String(a.account).toLowerCase(),a.marketId,String(a.quantity),String(a.price),String(a.deficit)],
          );
          break;
        case "SignerApproved":
          await client.query(
            `INSERT INTO signer_delegations(account,signer,expiry) VALUES($1,$2,$3)
             ON CONFLICT(account,signer) DO UPDATE SET expiry=EXCLUDED.expiry`,
            [String(a.account).toLowerCase(), String(a.signer).toLowerCase(), String(a.expiry)],
          );
          break;
        case "SignerRevoked":
          await client.query(
            "DELETE FROM signer_delegations WHERE account=$1 AND signer=$2",
            [String(a.account).toLowerCase(), String(a.signer).toLowerCase()],
          );
          break;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

function decodeAny(abi: Abi, log: Log): OrderedEvent | undefined {
  try {
    const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
    if (!log.transactionHash || log.logIndex === null || log.blockNumber === null || log.transactionIndex === null) return;
    if (typeof decoded.eventName !== "string" || !decoded.args || Array.isArray(decoded.args)) return;
    return {
      chainId: ARC_CHAIN_ID,
      transactionHash: log.transactionHash,
      logIndex: log.logIndex,
      blockNumber: log.blockNumber,
      transactionIndex: log.transactionIndex,
      eventName: decoded.eventName,
      args: decoded.args as unknown as Record<string, unknown>,
      address: log.address,
    };
  } catch {
    return undefined;
  }
}

async function collateralDelta(client: import("pg").PoolClient, account: string, delta: bigint): Promise<void> {
  await client.query(
    `INSERT INTO collateral_projection(account,balance) VALUES($1,$2)
     ON CONFLICT(account) DO UPDATE SET balance=collateral_projection.balance + EXCLUDED.balance`,
    [account.toLowerCase(), delta.toString()],
  );
}

function json(value: unknown): string {
  return JSON.stringify(value, (_, item) => (typeof item === "bigint" ? item.toString() : item));
}

function requiredString(values: Record<string, bigint | string | boolean>, field: string): string {
  const value = values[field];
  if (typeof value !== "string") throw new Error(`event field ${field} is not a string`);
  return value;
}

function requiredBigInt(values: Record<string, bigint | string | boolean>, field: string): bigint {
  const value = values[field];
  if (typeof value !== "bigint" && typeof value !== "string") {
    throw new Error(`event field ${field} is not numeric`);
  }
  return BigInt(value);
}
