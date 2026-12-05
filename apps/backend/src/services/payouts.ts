import type { PayoutRecord } from "@repo/types";
import { db } from "../prisma/db";
import {
  MAX_EXPIRY_AGE_BLOCKS,
  type Payer,
  type SimulatedBehavior,
  type TransferOutcome,
} from "../solana/payer";
import { lockWorker, type Tx } from "./locks";

type Deps = { payer: Payer };
type Client = Pick<typeof db, "orm">;
const lookup = (client: Client, id: number) => client.orm.public.Payouts.where({ id }).first();
type PayoutRow = NonNullable<Awaited<ReturnType<typeof lookup>>>;

export class PayoutError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409,
  ) {
    super(message);
  }
}

function publicReason(reason: string): string {
  switch (reason) {
    case "simulated transfer failure":
    case "simulated blockhash expired":
    case "Transaction failed on chain":
    case "Blockhash expired before the transaction landed":
      return reason;
    default:
      return "Transfer failed";
  }
}

function record(row: PayoutRow): PayoutRecord {
  const status = row.status;
  if (status !== "PROCESSING" && status !== "DONE" && status !== "FAILED") {
    throw new Error("Unsupported payout status");
  }
  return {
    id: row.id,
    status,
    amount: row.amount.toString(),
    signature: row.signature,
    failureReason: row.failure_reason === null ? null : publicReason(row.failure_reason),
  };
}

export async function listPayouts(workerId: number): Promise<PayoutRecord[]> {
  const rows = await db.orm.public.Payouts.where({ worker_id: workerId })
    .orderBy((p) => p.id.desc())
    .all();
  // PENDING is the old placeholder format and has no public state in the current protocol.
  return rows.filter((row) => row.status !== "PENDING").map(record);
}

async function workerSnapshot(tx: Tx, workerId: number) {
  const worker = await lockWorker(tx, workerId);
  if (!worker) throw new Error("Worker not found");
  // A processing payout, if any, is necessarily the newest: reservation holds this same lock.
  const latest = await tx.orm.public.Payouts.where({ worker_id: workerId })
    .orderBy((p) => p.id.desc())
    .first();
  return { worker, latest };
}

// Bound even an RPC that never returns. A late submit can still have been forwarded, so only
// prepare may surface a timeout as an error. Submit/check timeouts leave the recorded funds locked.
async function withDeadline<T>(call: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Payment RPC timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function outcomeOf(call: () => Promise<TransferOutcome>, timeout: number): Promise<TransferOutcome> {
  try {
    return await withDeadline(call, timeout);
  } catch {
    return { status: "unknown", reason: "Payment RPC unavailable" };
  }
}

export async function requestPayout(
  { payer }: Deps,
  workerId: number,
  simulate?: SimulatedBehavior,
): Promise<PayoutRecord> {
  const initial = await db.transaction((tx) => workerSnapshot(tx, workerId));
  if (initial.latest?.status === "PROCESSING") {
    const result = await reconcilePayout({ payer }, initial.latest.id);
    if (result.status === "PROCESSING") throw new PayoutError("A payout is already in progress", 409);
    return result;
  }

  let amount = initial.worker.pending_amount;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (amount === 0n) throw new PayoutError("Nothing to pay out", 400);
    if (amount < 0n) throw new Error("Negative pending balance");
    const prepared = await withDeadline(
      () =>
        payer.prepare({
          to: initial.worker.address,
          lamports: amount,
          ...(simulate && payer.mode === "simulated" ? { simulate } : {}),
        }),
      15000,
    ).catch((error: unknown) => {
      // Only locally generated business errors may determine the HTTP status.
      const message =
        error instanceof Error && error.message === "Treasury balance too low"
          ? error.message
          : "Could not prepare payout";
      throw new Error(message);
    });
    if (!prepared.signature) throw new Error("Payer prepared an unsigned transfer");

    const reservation = await db.transaction(async (tx) => {
      const { worker, latest } = await workerSnapshot(tx, workerId);
      if (latest?.status === "PROCESSING") throw new PayoutError("A payout is already in progress", 409);
      // Comparing just the amount misses a withdrawal followed by a new vote of the same value.
      if (latest?.id !== initial.latest?.id) throw new PayoutError("Balance changed, try again", 409);
      if (worker.pending_amount !== amount) return { changedAmount: worker.pending_amount } as const;
      // Solana signing is deterministic within a blockhash. Never count one signature twice.
      const duplicate = await tx.orm.public.Payouts.where({
        worker_id: workerId,
        signature: prepared.signature,
      }).first();
      if (duplicate) throw new PayoutError("Transfer signature already used, try again", 409);
      await tx.orm.public.Worker.where({ id: workerId }).update({
        pending_amount: 0n,
        locked_amount: worker.locked_amount + amount,
      });
      const row = await tx.orm.public.Payouts.create({
        worker_id: workerId,
        amount,
        status: "PROCESSING",
        mode: payer.mode === "simulated" ? "SIMULATED" : "SOLANA",
        signature: prepared.signature,
        last_valid_block_height: prepared.lastValidBlockHeight,
      });
      return { row } as const;
    });
    if (reservation.row) {
      // Commit before the only broadcast. Every recovery path below uses check exclusively.
      const outcome = await outcomeOf(() => payer.submit(prepared), 65000);
      return settleOrKeepProcessing(reservation.row, outcome);
    }
    amount = reservation.changedAmount;
  }
  throw new PayoutError("Balance changed, try again", 409);
}

export async function settlePayout(payoutId: number, outcome: TransferOutcome): Promise<PayoutRecord> {
  return db.transaction(async (tx) => {
    const owner = await tx.orm.public.Payouts.where({ id: payoutId }).select("worker_id").first();
    if (!owner) throw new Error("Payout not found");
    const worker = await lockWorker(tx, owner.worker_id);
    if (!worker) throw new Error("Worker not found");
    const row = await lookup(tx, payoutId);
    if (!row) throw new Error("Payout not found");
    if (row.status !== "PROCESSING" || (outcome?.status !== "confirmed" && outcome?.status !== "failed")) {
      return record(row);
    }

    const confirmed = outcome.status === "confirmed";
    if (confirmed) {
      await tx.query(
        db.raw.sql`UPDATE "Worker" SET locked_amount = locked_amount - ${row.amount},
        paid_amount = paid_amount + ${row.amount} WHERE id = ${worker.id}`
          .affectedCount()
          .build(),
      );
    } else {
      await tx.orm.public.Worker.where({ id: worker.id }).update({
        locked_amount: worker.locked_amount - row.amount,
        pending_amount: worker.pending_amount + row.amount,
      });
    }
    const status = confirmed ? "DONE" : "FAILED";
    const failure_reason = confirmed ? null : publicReason(outcome.reason);
    await tx.orm.public.Payouts.where({ id: payoutId }).update({ status, failure_reason });
    return record({ ...row, status, failure_reason });
  });
}

async function settleOrKeepProcessing(row: PayoutRow, outcome: TransferOutcome): Promise<PayoutRecord> {
  try {
    return await settlePayout(row.id, outcome);
  } catch {
    console.error(`Could not settle payout ${row.id}. Reconciliation required.`);
    return record(row);
  }
}

export async function reconcilePayout({ payer }: Deps, payoutId: number): Promise<PayoutRecord> {
  const row = await lookup(db, payoutId);
  if (!row) throw new Error("Payout not found");
  if (row.status !== "PROCESSING") return record(row);
  if (
    row.mode !== (payer.mode === "simulated" ? "SIMULATED" : "SOLANA") ||
    !row.signature ||
    row.last_valid_block_height === null
  ) {
    console.error(
      `Cannot check payout ${row.id} with the configured payer. Inspect the mode and signature metadata.`,
    );
    return record(row);
  }
  const input = {
    signature: row.signature,
    lastValidBlockHeight: row.last_valid_block_height,
    maxExpiryAgeBlocks: MAX_EXPIRY_AGE_BLOCKS,
  };
  const outcome = await outcomeOf(() => payer.check(input), 15000);
  if (outcome?.status === "unknown" && outcome.reason === "Signature may be outside recent RPC history") {
    console.warn(`Payout ${row.id} needs historical signature verification.`);
  }
  return settleOrKeepProcessing(row, outcome);
}

export async function reconcileAllProcessing(deps: Deps): Promise<PayoutRecord[]> {
  const rows = await db.orm.public.Payouts.where({ status: "PROCESSING" })
    .orderBy((p) => p.id.asc())
    .select("id")
    .all();
  const results: PayoutRecord[] = [];
  for (const row of rows) results.push(await reconcilePayout(deps, row.id));
  return results;
}
