import { Router } from "express";
import jwt from "jsonwebtoken";
import { db } from "../prisma/db";
import { createSubmissionInput } from "../types";
import { workerMiddleware } from "../middleware/workerMiddleware";
import { getNextTask } from "../services/nextTask";
import { lockTask, lockWorker } from "../services/locks";
import type { AppDeps } from "../app";
import { listPayouts, PayoutError, requestPayout } from "../services/payouts";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";

const router = Router();

router.get("/nonce", (req, res) => {
    const nonce = `Sign in to application decentralized fiverr as worker at ${Date.now()}`;
    res.json({ nonce });
});

router.post("/signup", async (req, res) => {
    const address = req.body.address || req.body.walletId;
    const { nonce, signature } = req.body;

    if (!address || !nonce || !signature) {
        return res.status(400).json({ message: "address, nonce, and signature are required" });
    }

    try {
        const messageBytes = new TextEncoder().encode(nonce);
        const signatureBytes = bs58.decode(signature);
        const publicKeyBytes = new PublicKey(address).toBytes();

        const isValidSignature = nacl.sign.detached.verify(
            messageBytes,
            signatureBytes,
            publicKeyBytes
        );

        if (!isValidSignature) {
            return res.status(401).json({ message: "Invalid signature" });
        }
    } catch (e) {
        console.error("Signature verification error:", e);
        return res.status(401).json({ message: "Signature verification failed" });
    }

    const worker = await db.orm.public.Worker.upsert({
        create: {
            address: address,
        },
        update: {
        },
        conflictOn: {
            address: address,
        },
    });

    const token = jwt.sign(
        { id: worker?.id },
        process.env.WORKER_JWT_SECRET || 'your-secret-key-change-in-prod',
        { expiresIn: '7d' }
    );

    res.json({ token });
});

//get(nextTask)
router.get("/nextTask", workerMiddleware, async (req, res) => {
    const workerId = req.body.workerId
    const task = await getNextTask(db, workerId);
    if (!task) {
        return res.status(404).json({ message: "No more tasks left for you" });
    }
    res.status(200).json({
        task
    });
})

//post(submission)
// One transaction, locks in the fixed order Task -> Worker (services/locks.ts):
// lockTask -> capacity/state checks -> duplicate check -> insert submission -> lockWorker -> credit -> count.
type SubmissionOutcome = { status: number; body: unknown };

const isDuplicateVote = (e: any): boolean => {
    const err = e?.sqlState ? e : e?.cause;
    return err?.sqlState === "23505" && (err?.constraint === undefined || err.constraint === "Submission_task_id_worker_id_key");
};

router.post("/submission", workerMiddleware, async (req, res) => {
    const parsedData = createSubmissionInput.safeParse(req.body)
    if (!parsedData.success) {
        return res.status(411).json({ message: "invalid input", "err:": parsedData.error });
    }
    const workerId: number = req.body.workerId;
    const { taskId, optionId } = parsedData.data;
    try {
        const outcome = await db.transaction(async (tx): Promise<SubmissionOutcome> => {
            const task = await lockTask(tx, taskId);
            if (!task) {
                return { status: 404, body: { message: "Task not found" } };
            }
            const atCap = task.submission_count >= task.max_submissions;
            if (task.done || task.status !== "ACTIVE" || atCap) {
                if (atCap && !task.done && task.status === "ACTIVE") {
                    // Heal a legacy/inconsistent at-cap row; returning (not throwing) commits this write.
                    await tx.orm.public.Task.where({ id: task.id }).update({ done: true, status: "COMPLETED" });
                }
                return { status: 400, body: { message: "Task already completed" } };
            }

            const option = await tx.orm.public.Option.where({ id: optionId, task_id: taskId }).first();
            if (!option) {
                return { status: 404, body: { message: "Option not found for this task" } };
            }

            const existing = await tx.orm.public.Submission.where({ task_id: taskId, worker_id: workerId }).first();
            if (existing) {
                return { status: 409, body: { message: "Already voted on this task" } };
            }

            const submission = await tx.orm.public.Submission.create({
                worker_id: workerId,
                task_id: taskId,
                option_id: optionId,
            });

            const worker = await lockWorker(tx, workerId);
            if (!worker) {
                throw new Error("Worker not found");
            }
            await tx.orm.public.Worker
                .where({ id: workerId })
                .update({ pending_amount: worker.pending_amount + task.reward_per_vote });

            const newCount = task.submission_count + 1;
            const isCompleted = newCount >= task.max_submissions;
            await tx.orm.public.Task
                .where({ id: task.id })
                .update({
                    submission_count: newCount,
                    done: isCompleted,
                    status: isCompleted ? "COMPLETED" : "ACTIVE",
                });

            const nextTask = await getNextTask(tx, workerId);
            return { status: 200, body: { submissionId: submission.id, nextTask } };
        });

        return res.status(outcome.status).json(outcome.body);
    } catch (e: any) {
        console.log(`transaction rolled back,error:${e}`);
        if (e?.message === "Worker not found") {
            return res.status(404).json({ message: "Worker not found" });
        }
        if (isDuplicateVote(e)) {
            return res.status(409).json({ message: "Already voted on this task" });
        }
        return res.status(500).json({ message: "Failed to submit task" });
    }
})
//get(balance)
router.get("/balance", workerMiddleware, async (req, res) => {
    const workerId = req.body.workerId;
    const worker = await db.orm.public.Worker.where({ id: workerId }).first();
    if (!worker) {
        return res.status(404).json("Did not find requested worker")
    }
    res.status(200).json({
        pendingAmount: worker.pending_amount,
        lockedAmount: worker.locked_amount,
        paidAmount: worker.paid_amount,
    })
})

router.get("/payouts", workerMiddleware, async (req, res) => {
    res.json({ payouts: await listPayouts(req.body.workerId) });
});

export function createWorkerRouter(deps: AppDeps) {
    const workerRouter = Router();
    workerRouter.use(router);
    workerRouter.post("/payout", workerMiddleware, async (req, res) => {
        const hint = req.get("x-simulate-payout");
        const simulate = deps.payer.mode === "simulated" &&
            (hint === "fail" || hint === "unknown-landed" || hint === "unknown-lost") ? hint : undefined;
        try {
            const payout = await requestPayout(deps, req.body.workerId, simulate);
            return res.status(payout.status === "PROCESSING" ? 202 : 200).json(payout);
        } catch (error) {
            if (error instanceof PayoutError) return res.status(error.status).json({ message: error.message });
            if (error instanceof Error && error.message === "Worker not found") {
                return res.status(404).json({ message: "Did not find requested worker" });
            }
            const message = error instanceof Error && error.message === "Treasury balance too low"
                ? error.message : "Could not request payout";
            return res.status(500).json({ message });
        }
    });
    return workerRouter;
}
