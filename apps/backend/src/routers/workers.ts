import { Router } from "express";
import jwt from "jsonwebtoken";
import { db } from "../prisma/db";
import { createSubmissionInput } from "../types";
import { workerMiddleware } from "../middleware/workerMiddleware";
import { getNextTask } from "../services/nextTask";
import { lockTask, lockWorker } from "../services/locks";
import { LAMPORTS_PER_SOL } from "../config";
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
    })
})
//post(payout)
router.post("/payout", workerMiddleware, async (req, res) => {
    //steps
    //inside a transaction first reduce pending_amount and increase locked amount ,create payout and set status to pending 
    //then send the actual transaction through the solana blockchain
    //update status to completed if transaction successful else failed 
    //signature must
    const workerId = req.body.workerId;
    //TODO: hardcoded txn id here for now need to dynamically add it later 
    const txn_id = "abkdkdkd";
    try {
        const payout = await db.transaction(async (tx) => {
            const worker = await tx.orm.public.Worker.where({ id: workerId }).first();
            if (!worker) {
                throw new Error("Worker not found");
            }
            const address = worker.address;
            const pending_amount = worker.pending_amount;
            const locked_amount = worker.locked_amount;
            
            await tx.orm.public.Worker
                .where({ id: workerId })
                .update({ pending_amount: BigInt(0), locked_amount: locked_amount + pending_amount });     
            const createdPayout = await tx.orm.public.Payouts.create({
                worker_id: workerId,
                amount: pending_amount,
                status: "PENDING",
                signature: txn_id
            });  
            //TODO: implement the actual solana transaction logic here 
            return createdPayout;
        });

        return res.status(200).json({
            message: "Payout initiated",
            amount: payout.amount.toString(),
            signature: txn_id
        });
    } catch (e: any) {
        console.log(e);
        if (e?.message === "Worker not found") {
            return res.status(404).json({ message: "Did not find requested worker" });
        }
        await db.orm.public.Payouts.create({
            worker_id: workerId,
            status: "FAILED",
            amount: BigInt(Math.floor(0.01 * LAMPORTS_PER_SOL)),
            signature: txn_id
        });
        return res.status(500).json({ message: "Transaction failed" });
    }
})
export default router;