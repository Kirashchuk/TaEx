import { readFile } from "node:fs/promises";
import { AbiCoder, Contract, JsonRpcProvider, Wallet, id, keccak256 } from "ethers";
import WebSocket from "ws";
import type { Config } from "./config.js";
import type { Database } from "./database.js";

interface MatcherOrder {
  order: {
    account: string;
    marketId: string;
    quantity: string | number;
    limitPrice: string | number;
    nonce: number;
    expiry: number;
    maxFeeRate: string | number;
    reduceOnly: boolean;
    clientOrderId: string;
    signature: string;
  };
  orderHash: string;
}

interface MatcherFill {
  maker: MatcherOrder;
  taker: MatcherOrder;
  price: string | number;
  quantity: string | number;
  matchSequence: number;
}

const settlementAbi = [
  "function settleFill((bytes32 fillId,bytes32 marketId,bytes32 makerOrderHash,bytes32 takerOrderHash,uint256 price,uint256 quantity,uint256 makerFeeRate,uint256 takerFeeRate,uint256 matchSequence,uint256 deadline) fill,(address account,bytes32 marketId,int256 quantity,uint256 limitPrice,uint256 nonce,uint256 expiry,uint256 maxFeeRate,bool reduceOnly,bytes32 clientOrderId) makerOrder,bytes makerSignature,(address account,bytes32 marketId,int256 quantity,uint256 limitPrice,uint256 nonce,uint256 expiry,uint256 maxFeeRate,bool reduceOnly,bytes32 clientOrderId) takerOrder,bytes takerSignature)",
] as const;

export class Relay {
  private contract?: Contract;
  private provider?: JsonRpcProvider;

  constructor(private readonly config: Config, private readonly db: Database) {}

  async initialize(): Promise<boolean> {
    if (!this.config.keystorePath || !this.config.keystorePassword) return false;
    const encrypted = await readFile(this.config.keystorePath, "utf8");
    const wallet = await Wallet.fromEncryptedJson(encrypted, this.config.keystorePassword);
    this.provider = new JsonRpcProvider(this.config.rpcUrl, 5_042_002, { staticNetwork: true });
    this.contract = new Contract(this.config.settlementEngine, settlementAbi, wallet.connect(this.provider));
    return true;
  }

  run(signal: AbortSignal): void {
    if (!this.contract) return;
    const connect = () => {
      if (signal.aborted) return;
      const socket = new WebSocket(this.config.matcherWsUrl);
      socket.on("open", () => {
        void this.replayFills().catch((error: unknown) => {
          console.error("relay replay failed", error instanceof Error ? error.message : "unknown error");
          socket.close();
        });
      });
      socket.on("message", (raw) => {
        void this.onMessage(raw.toString()).catch((error: unknown) => {
          console.error("relay fill failed", error instanceof Error ? error.message : "unknown error");
          socket.close();
        });
      });
      socket.on("close", () => setTimeout(connect, 1_000));
      socket.on("error", () => socket.close());
      signal.addEventListener("abort", () => socket.close(), { once: true });
    };
    connect();
  }

  private async onMessage(raw: string): Promise<void> {
    const event = JSON.parse(raw) as { type: string; data?: MatcherFill };
    if (event.type !== "fill" || !event.data || !this.contract) return;
    await this.onFill(event.data);
  }

  private async replayFills(): Promise<void> {
    const response = await fetch(`${this.config.matcherHttpUrl}/v1/fills`);
    if (!response.ok) throw new Error(`matcher fill replay returned ${response.status}`);
    const fills = await response.json() as MatcherFill[];
    for (const fill of fills) await this.onFill(fill);
  }

  private async onFill(f: MatcherFill): Promise<void> {
    if (!this.contract || !this.provider) return;
    const deadline = Math.min(f.maker.order.expiry, f.taker.order.expiry);
    const fillBase = {
      marketId: f.maker.order.marketId,
      makerOrderHash: f.maker.orderHash,
      takerOrderHash: f.taker.orderHash,
      price: BigInt(f.price),
      quantity: BigInt(f.quantity),
      makerFeeRate: this.config.makerFeeRate,
      takerFeeRate: this.config.takerFeeRate,
      matchSequence: BigInt(f.matchSequence),
      deadline: BigInt(deadline),
    };
    const fillId = keccak256(
      AbiCoder.defaultAbiCoder().encode(
        ["bytes32","bytes32","bytes32","bytes32","uint256","uint256","uint256","uint256","uint256","uint256"],
        [id("Fill(bytes32 marketId,bytes32 makerOrderHash,bytes32 takerOrderHash,uint256 price,uint256 quantity,uint256 makerFeeRate,uint256 takerFeeRate,uint256 matchSequence,uint256 deadline)"),fillBase.marketId,fillBase.makerOrderHash,fillBase.takerOrderHash,fillBase.price,fillBase.quantity,fillBase.makerFeeRate,fillBase.takerFeeRate,fillBase.matchSequence,fillBase.deadline],
      ),
    );
    const matcherFillKey = stableMatcherFillKey(f);
    const priorMatcherFill = await this.db.query<{ fill_id: string; status: string }>(
      "SELECT fill_id,status FROM relay_transactions WHERE matcher_fill_key=$1",
      [matcherFillKey],
    );
    if (priorMatcherFill.rows[0]?.status === "confirmed") return;
    if (priorMatcherFill.rows[0]?.status === "discarded") {
      await this.db.query("UPDATE relay_transactions SET matcher_fill_key=NULL WHERE fill_id=$1", [priorMatcherFill.rows[0].fill_id]);
    } else if (priorMatcherFill.rows[0] && priorMatcherFill.rows[0].fill_id !== fillId) {
      throw new Error("relay fee configuration changed for an already observed matcher fill");
    }
    await this.db.query(
      `INSERT INTO relay_transactions(fill_id,matcher_fill_key,status) VALUES($1,$2,'submitting')
       ON CONFLICT(fill_id) DO UPDATE SET
         matcher_fill_key=COALESCE(relay_transactions.matcher_fill_key,EXCLUDED.matcher_fill_key)`,
      [fillId, matcherFillKey],
    );
    const existing = await this.db.query<{ status: string; transaction_hash: string | null }>("SELECT status,transaction_hash FROM relay_transactions WHERE fill_id=$1", [fillId]);
    if (existing.rows[0]?.status === "confirmed") return;
    if (existing.rows[0]?.status === "submitted" && existing.rows[0].transaction_hash) {
      const receipt = await this.provider.getTransactionReceipt(existing.rows[0].transaction_hash);
      if (!receipt) return;
      if (receipt.status === 1) {
        await this.db.query("UPDATE relay_transactions SET status='confirmed',updated_at=NOW() WHERE fill_id=$1", [fillId]);
        return;
      }
      await this.db.query(
        "UPDATE relay_transactions SET status='failed',error='previous submitted transaction reverted',updated_at=NOW() WHERE fill_id=$1",
        [fillId],
      );
    }
    if (deadline <= Math.floor(Date.now() / 1000)) {
      await this.db.query(
        "UPDATE relay_transactions SET status='discarded',error=$2,updated_at=NOW() WHERE fill_id=$1 AND status IN ('submitting','failed')",
        [fillId, `settlement deadline ${deadline} expired before submission`],
      );
      return;
    }
    const claim = await this.db.query(
      "UPDATE relay_transactions SET status='processing',updated_at=NOW() WHERE fill_id=$1 AND status IN ('submitting','failed') RETURNING 1",
      [fillId],
    );
    if (claim.rowCount === 0) return;
    try {
      const tx = await this.contract.getFunction("settleFill")(
        { fillId, ...fillBase },
        stripSignature(f.maker.order),
        f.maker.order.signature,
        stripSignature(f.taker.order),
        f.taker.order.signature,
        { gasPrice: this.config.relayGasPrice, gasLimit: this.config.relayGasLimit },
      );
      await this.db.query(
        "UPDATE relay_transactions SET transaction_hash=$2,status='submitted',updated_at=NOW() WHERE fill_id=$1",
        [fillId, tx.hash],
      );
      await tx.wait(1);
      await this.db.query(
        "UPDATE relay_transactions SET status='confirmed',updated_at=NOW() WHERE fill_id=$1",
        [fillId],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 2_000) : "unknown relay error";
      await this.db.query(
        "UPDATE relay_transactions SET status='failed',error=$2,updated_at=NOW() WHERE fill_id=$1",
        [fillId, message],
      );
      throw error;
    }
  }
}

export function stableMatcherFillKey(f: MatcherFill): string {
  return keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ["bytes32", "bytes32", "uint256", "uint256", "uint256"],
      [f.maker.orderHash, f.taker.orderHash, BigInt(f.matchSequence), BigInt(f.price), BigInt(f.quantity)],
    ),
  );
}

function stripSignature(order: MatcherOrder["order"]) {
  const { signature: _, ...unsigned } = order;
  return unsigned;
}
