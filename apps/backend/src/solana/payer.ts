import { randomUUID } from "node:crypto";
import bs58 from "bs58";
import {
  Connection,
  Keypair,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";

// A transfer error is not a transfer failure. A confirmation can time out after the transaction was
// broadcast, so the driver separates three moments: prepare (build + sign, broadcast nothing, the
// signature is known up front), submit (broadcast + wait), and check (ask the chain later).
// Only a DEFINITE "failed" may ever lead to a refund; "unknown" means it may still land.

export type PaymentsMode = "simulated" | "solana";
export type TransferOutcome =
  | { status: "confirmed" }
  | { status: "failed"; reason: string } // definite: nothing was or ever will be paid
  | { status: "unknown"; reason: string }; // may still land; never refund on this
export interface PreparedTransfer {
  signature: string;
  lastValidBlockHeight: bigint;
  serialized: Uint8Array;
}
export type SimulatedBehavior = "confirm" | "fail" | "unknown-landed" | "unknown-lost";

interface TransferCheck {
  signature: string;
  lastValidBlockHeight: bigint;
  /** Beyond this age a missing signature is inconclusive on a history-pruning RPC. */
  maxExpiryAgeBlocks?: number;
}

export interface Payer {
  readonly mode: PaymentsMode;
  /** Treasury address. "simulated-treasury" in simulated mode. */
  readonly address: string;
  /** Builds and signs. Broadcasts nothing. A throw here means nothing was sent. */
  prepare(input: { to: string; lamports: bigint; simulate?: SimulatedBehavior }): Promise<PreparedTransfer>;
  /** Broadcasts and waits. Never throws: every error becomes an outcome. */
  submit(prepared: PreparedTransfer): Promise<TransferOutcome>;
  /** Asks the chain what happened to an earlier signature. Never throws. */
  check(input: TransferCheck): Promise<TransferOutcome>;
}

/** Turns any thrown value into a short string without ever throwing itself. */
function describeError(e: unknown): string {
  try {
    if (e instanceof Error) return e.message || e.name;
    if (typeof e === "string") return e;
    return String(e);
  } catch {
    return "unprintable error";
  }
}

// ---------------------------------------------------------------------------------------------
// Simulated
// ---------------------------------------------------------------------------------------------

const SIMULATED_BEHAVIORS: readonly SimulatedBehavior[] = ["confirm", "fail", "unknown-landed", "unknown-lost"];
const SIMULATED_SIGNATURE =
  /^simulated-(confirm|fail|unknown-landed|unknown-lost)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Stateless: the behavior is encoded in the signature and read back by submit/check. */
export class SimulatedPayer implements Payer {
  readonly mode = "simulated" as const;
  readonly address = "simulated-treasury";

  async prepare(input: { to: string; lamports: bigint; simulate?: SimulatedBehavior }): Promise<PreparedTransfer> {
    const behavior = input.simulate ?? "confirm";
    if (!SIMULATED_BEHAVIORS.includes(behavior)) {
      throw new Error(`Unknown simulated behavior: ${describeError(behavior)}`);
    }
    return {
      signature: `simulated-${behavior}-${randomUUID()}`,
      lastValidBlockHeight: 0n,
      serialized: new Uint8Array(),
    };
  }

  async submit(prepared: PreparedTransfer): Promise<TransferOutcome> {
    switch (behaviorOf(prepared.signature)) {
      case "confirm":
        return { status: "confirmed" };
      case "fail":
        return { status: "failed", reason: "simulated transfer failure" };
      case "unknown-landed":
      case "unknown-lost":
        return { status: "unknown", reason: "simulated confirmation timeout" };
      default:
        return { status: "unknown", reason: "Unrecognised simulated signature" };
    }
  }

  async check(input: TransferCheck): Promise<TransferOutcome> {
    switch (behaviorOf(input.signature)) {
      case "confirm":
      case "unknown-landed":
        return { status: "confirmed" };
      case "fail":
        return { status: "failed", reason: "simulated transfer failure" };
      case "unknown-lost":
        return { status: "failed", reason: "simulated blockhash expired" };
      default:
        return { status: "unknown", reason: "Unrecognised simulated signature" };
    }
  }
}

function behaviorOf(signature: unknown): SimulatedBehavior | undefined {
  if (typeof signature !== "string") return undefined;
  return SIMULATED_SIGNATURE.exec(signature)?.[1] as SimulatedBehavior | undefined;
}

// ---------------------------------------------------------------------------------------------
// Solana
// ---------------------------------------------------------------------------------------------

/** Kept on top of the transfer amount so the treasury can always pay the network fee. */
const FEE_RESERVE_LAMPORTS = 5000n;
const CONFIRM_POLL_MS = 2_000;
const CONFIRM_TIMEOUT_MS = 60_000;
/**
 * "No status" means "expired" only once the confirmed height is this many blocks past
 * lastValidBlockHeight. The height and status reads are separate requests that a load-balanced RPC
 * can answer from different nodes; a lagging status node may not yet have the block that holds the
 * transaction. The margin gives that node time to catch up before we ever call the transfer failed.
 */
export const EXPIRY_MARGIN_BLOCKS = 150;
// Reconciliation assumes the RPC serves signature history throughout this recent window.
export const MAX_EXPIRY_AGE_BLOCKS = 300;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class SolanaPayer implements Payer {
  readonly mode = "solana" as const;
  readonly address: string;
  private readonly connection: Connection;
  private readonly keypair: Keypair;

  constructor(rpcUrl: string, secretKeyBase58: string) {
    let keypair: Keypair;
    try {
      keypair = Keypair.fromSecretKey(bs58.decode(secretKeyBase58));
    } catch {
      // Never echo the key or the decoder's message.
      throw new Error("TREASURY_WALLET_SECRET_KEY is not a valid base58 secret key");
    }
    this.keypair = keypair;
    this.address = keypair.publicKey.toBase58();
    this.connection = new Connection(rpcUrl, "confirmed");
  }

  async prepare(input: { to: string; lamports: bigint; simulate?: SimulatedBehavior }): Promise<PreparedTransfer> {
    const toPubkey = new PublicKey(input.to);
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash("confirmed");
    const balance = BigInt(await this.connection.getBalance(this.keypair.publicKey, "confirmed"));
    if (balance < input.lamports + FEE_RESERVE_LAMPORTS) {
      throw new Error("Treasury balance too low");
    }
    const transaction = new Transaction();
    transaction.add(
      SystemProgram.transfer({ fromPubkey: this.keypair.publicKey, toPubkey, lamports: input.lamports }),
    );
    transaction.recentBlockhash = blockhash;
    transaction.feePayer = this.keypair.publicKey;
    transaction.sign(this.keypair);
    const first = transaction.signature;
    if (!first) {
      throw new Error("Transaction was not signed");
    }
    return {
      signature: bs58.encode(first),
      lastValidBlockHeight: BigInt(lastValidBlockHeight),
      serialized: transaction.serialize(),
    };
  }

  async submit(prepared: PreparedTransfer): Promise<TransferOutcome> {
    try {
      try {
        await this.connection.sendRawTransaction(prepared.serialized, { maxRetries: 3 });
      } catch (e) {
        return sendErrorOutcome(e);
      }
      const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
      for (;;) {
        const outcome = await this.check({ ...prepared, maxExpiryAgeBlocks: MAX_EXPIRY_AGE_BLOCKS });
        if (outcome.status !== "unknown") return outcome;
        if (Date.now() + CONFIRM_POLL_MS > deadline) return outcome;
        await sleep(CONFIRM_POLL_MS);
      }
    } catch (e) {
      // Belt and braces: anything unexpected after we started may have broadcast.
      return { status: "unknown", reason: describeError(e) };
    }
  }

  async check(input: TransferCheck): Promise<TransferOutcome> {
    try {
      // Bounded checks need the slot and height from the same confirmed bank to detect a lagging
      // signature-status node. The standalone unbounded check only requires the initial height.
      const epoch = input.maxExpiryAgeBlocks === undefined
        ? undefined
        : await this.connection.getEpochInfo("confirmed");
      const initialHeight = input.maxExpiryAgeBlocks === undefined
        ? await this.connection.getBlockHeight("confirmed")
        : epoch?.blockHeight;
      const { context, value } = await this.connection.getSignatureStatuses([input.signature], {
        searchTransactionHistory: true,
      });
      if (!Array.isArray(value) || value.length !== 1) {
        return { status: "unknown", reason: "Unexpected signature status response" };
      }
      const status = value[0];
      if (status) {
        const settled = status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized";
        // An error seen only at `processed` (or with no confirmationStatus) may sit on a minority fork
        // that is dropped; the same signed transaction can still land and succeed on the majority fork.
        if (!settled) return { status: "unknown", reason: "Transaction processed but not yet confirmed" };
        if (status.err) return { status: "failed", reason: "Transaction failed on chain" };
        return { status: "confirmed" };
      }
      if (initialHeight === undefined || !Number.isSafeInteger(initialHeight) || initialHeight < 0) {
        return { status: "unknown", reason: "Missing confirmed block height" };
      }
      const height = BigInt(initialHeight);
      const blocksPastExpiry = height - input.lastValidBlockHeight;
      if (status !== null || blocksPastExpiry <= BigInt(EXPIRY_MARGIN_BLOCKS)) {
        return { status: "unknown", reason: "Transaction not found yet" };
      }
      if (input.maxExpiryAgeBlocks !== undefined) {
        const maxAge = BigInt(input.maxExpiryAgeBlocks);
        if (blocksPastExpiry > maxAge) {
          return { status: "unknown", reason: "Signature may be outside recent RPC history" };
        }
        if (!epoch || !Number.isSafeInteger(epoch.absoluteSlot) || epoch.absoluteSlot < 0 ||
            !Number.isSafeInteger(context?.slot) || context.slot < epoch.absoluteSlot) {
          return { status: "unknown", reason: "Signature status context does not establish expiry" };
        }
        // The status read may have crossed the history cutoff since the first height sample.
        const postHeight = BigInt(await this.connection.getBlockHeight({
          commitment: "confirmed", minContextSlot: context.slot,
        }));
        if (postHeight < height || postHeight - input.lastValidBlockHeight > maxAge) {
          return { status: "unknown", reason: "Signature may be outside recent RPC history" };
        }
      }
      return { status: "failed", reason: "Blockhash expired before the transaction landed" };
    } catch (e) {
      return { status: "unknown", reason: `RPC error: ${describeError(e)}` };
    }
  }
}

// web3 wraps RPC errors (including proxy failures) as SendTransactionError. Only a specific
// preflight rejection proves this send was rejected before broadcast.
function sendErrorOutcome(e: unknown): TransferOutcome {
  if (e instanceof SendTransactionError) {
    const message = describeError(e);
    if (/already been processed|AlreadyProcessed/i.test(message)) {
      return { status: "unknown", reason: message };
    }
    if (/^Transaction simulation failed:/i.test(e.transactionError.message)) {
      return { status: "failed", reason: message };
    }
    return { status: "unknown", reason: message };
  }
  return { status: "unknown", reason: `Send outcome unknown: ${describeError(e)}` };
}

// ---------------------------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------------------------

export function createPayerFromEnv(env: NodeJS.ProcessEnv = process.env): Payer {
  const mode = env["PAYMENTS_MODE"];
  if (mode === undefined || mode === "simulated") {
    return new SimulatedPayer();
  }
  if (mode === "solana") {
    const rpcUrl = env["SOLANA_RPC_URL"];
    const secret = env["TREASURY_WALLET_SECRET_KEY"];
    if (!rpcUrl || !secret) {
      throw new Error("PAYMENTS_MODE=solana requires SOLANA_RPC_URL and TREASURY_WALLET_SECRET_KEY");
    }
    return new SolanaPayer(rpcUrl, secret);
  }
  throw new Error("PAYMENTS_MODE must be simulated or solana");
}
