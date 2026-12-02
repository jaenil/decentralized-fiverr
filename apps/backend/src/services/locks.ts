import { db } from "../prisma/db";

/** The transaction context `db.transaction(async (tx) => …)` hands its callback. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TaskRow = {
    id: number;
    user_id: number;
    amount: bigint;
    reward_per_vote: bigint;
    max_submissions: number;
    submission_count: number;
    done: boolean;
    status: "ACTIVE" | "COMPLETED" | "EXHAUSTED";
};

export type WorkerRow = {
    id: number;
    address: string;
    pending_amount: bigint;
    locked_amount: bigint;
};

// Row locks are the ONLY way a task counter or a worker balance is read for writing.
// Lock order is always Task, then Worker: never lock a Task while holding a Worker lock.
// The raw plans are built from `db.raw` (the lane is just a plan builder) and run with `tx.query`,
// which executes them on the transaction's connection, so the lock is held until COMMIT/ROLLBACK.
//
// Lock strength is FOR NO KEY UPDATE, the lock a plain UPDATE of non-key columns takes. It excludes
// every other locker/writer of the row (so counters and balances read here are fresh and exclusive),
// but, unlike FOR UPDATE, it does not conflict with the FOR KEY SHARE lock that inserting a row with
// a foreign key takes on the referenced row. With FOR UPDATE, two votes by one worker deadlock:
// each INSERT INTO "Submission" takes KEY SHARE on the worker, then each waits for the other to
// release it before it can upgrade to FOR UPDATE (provoked by concurrency.test.ts).

/** SELECT … FROM "Task" WHERE id = $1 FOR NO KEY UPDATE. Returns the fresh row, or null. */
export async function lockTask(tx: Tx, taskId: number): Promise<TaskRow | null> {
    const plan = db.raw.sql`SELECT id, user_id, amount, reward_per_vote, max_submissions, submission_count, done, status::text AS status
        FROM "Task" WHERE id = ${taskId} FOR NO KEY UPDATE`
        .returnsRow({
            id: "pg/int4@1",
            user_id: "pg/int4@1",
            amount: "pg/int8@1",
            reward_per_vote: "pg/int8@1",
            max_submissions: "pg/int4@1",
            submission_count: "pg/int4@1",
            done: "pg/bool@1",
            status: "pg/text@1",
        })
        .build();
    const [row] = await tx.query(plan);
    return row ? { ...row, status: row.status as TaskRow["status"] } : null;
}

/** SELECT … FROM "Worker" WHERE id = $1 FOR NO KEY UPDATE. Returns the fresh row, or null. */
export async function lockWorker(tx: Tx, workerId: number): Promise<WorkerRow | null> {
    const plan = db.raw.sql`SELECT id, address, pending_amount, locked_amount
        FROM "Worker" WHERE id = ${workerId} FOR NO KEY UPDATE`
        .returnsRow({
            id: "pg/int4@1",
            address: "pg/text@1",
            pending_amount: "pg/int8@1",
            locked_amount: "pg/int8@1",
        })
        .build();
    const [row] = await tx.query(plan);
    return row ?? null;
}
