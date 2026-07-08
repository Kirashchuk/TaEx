import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

export type Database = pg.Pool;

export function database(url: string): Database {
  return new pg.Pool({ connectionString: url, max: 10, statement_timeout: 15_000 });
}

export async function migrate(pool: Database): Promise<void> {
  const migration = await readFile(
    fileURLToPath(new URL("../migrations/001_initial.sql", import.meta.url)),
    "utf8",
  );
  await pool.query(migration);
}

export async function rebuild(pool: Database, chainId: number, deploymentBlock: bigint): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "TRUNCATE processed_events, collateral_projection, position_projection, fills, liquidations, signer_delegations",
    );
    await client.query(
      `INSERT INTO indexer_cursor(chain_id, block_number, block_hash)
       VALUES ($1, $2, '') ON CONFLICT (chain_id)
       DO UPDATE SET block_number = EXCLUDED.block_number, block_hash = ''`,
      [chainId, (deploymentBlock - 1n).toString()],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
