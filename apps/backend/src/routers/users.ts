import { randomUUID } from "node:crypto";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { db } from "../prisma/db";

import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { userMiddleware } from "../middleware/userMiddleware";
import { getTaskResults } from "../services/taskResults";
import { createTaskInput, getTaskSubmissions, preSignedUrlQuery } from "../types";

import type { AppDeps } from "../app";
import type { CreateTaskResponse, PreSignedUrlResponse, TaskListResponse, TaskStatus } from "@repo/types";
import { LAMPORTS_PER_SOL } from "../config";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";

const commonRoutes = Router();
const region = process.env.AWS_REGION || "ap-south-1";
const bucket = process.env.S3_BUCKET || "decentralized-fiverr-jp";
const publicImageBase = (process.env.PUBLIC_IMAGE_BASE_URL || `https://${bucket}.s3.${region}.amazonaws.com`).replace(/\/+$/, "");
const imageExtensions = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
};
const client = new S3Client({
    credentials: {
        "accessKeyId": process.env.AWS_ACCESS_KEY_ID || "",
        "secretAccessKey": process.env.AWS_SECRET_ACCESS_KEY || "",
    },
    region,
    // The browser supplies the body after signing, so there is nothing to checksum yet.
    requestChecksumCalculation: "WHEN_REQUIRED",
});

//signin with a wallet
//must sign a message for the purpose
commonRoutes.post("/signup", async (req, res) => {

    const { name, address, nonce, signature } = req.body;

    //TODO: add sign verification logic here 

    if (!address || !nonce || !signature) {
        return res.status(400).json({ message: "address, nonce, and signature are required" });
    }
    try {
        const messageBytes = new TextEncoder().encode(nonce);
        const signatureBytes = bs58.decode(signature);
        const publickKeyBytes = new PublicKey(address).toBytes();

        const isValidSignature = nacl.sign.detached.verify(
            messageBytes,
            signatureBytes,
            publickKeyBytes
        )

        if (!isValidSignature) {
            return res.status(401).json({ message: "Invalid signature" });
        }
    } catch (e) {
        console.error("Signature verification error:", e);
        return res.status(401).json({ message: "Signature verification failed" });

    }

    const user = await db.orm.public.User.upsert({
        create: {
            name: name,
            address: address,
        },
        update: {
            name: name,
        },
        conflictOn: {
            address: address,
        },
    })

    const token = jwt.sign(
        { id: user?.id },
        process.env.JWT_SECRET || 'your-secret-key-change-in-prod',
        { expiresIn: '7d' }
    );

    res.json({ token });
})

commonRoutes.get("/preSignedUrl", userMiddleware, async (req, res) => {
    const parsedData = preSignedUrlQuery.safeParse(req.query);
    if (!parsedData.success) {
        return res.status(411).json({ message: "invalid input", "err:": parsedData.error });
    }

    const { contentType } = parsedData.data;
    const key = `${req.body.userId}/${randomUUID()}.${imageExtensions[contentType]}`;
    const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType });
    try {
        const url = await getSignedUrl(client, command, {
            expiresIn: 3600,
            signableHeaders: new Set(["content-type"]),
        });
        return res.status(200).json({ url, key, publicUrl: `${publicImageBase}/${key}` } satisfies PreSignedUrlResponse);
    } catch (e) {
        return res.status(500).json({ message: "Failed to generate pre-signed URL" });
    }
})

commonRoutes.get("/task", userMiddleware, async (req, res) => {
    const parsedData = getTaskSubmissions.safeParse(req.query);
    if (!parsedData.success) {
        return res.status(411).json({ message: "invalid input", "err:": parsedData.error });
    }

    const user_id = req.body.userId;
    //need task_id
    const taskId = parsedData.data.taskId;

    const task = await db.orm.public.Task.where({ id: taskId }).first();
    if (!task) {
        return res.status(404).json({ message: "Task not found" });
    }
    if (task?.user_id !== user_id) {
        return res.status(403).json({ message: "Unauthorized" })
    }
    const results = await getTaskResults(taskId);
    if (!results) {
        return res.status(404).json({ message: "Task not found" });
    }
    res.status(200).json(results);
})

//list the caller's tasks, newest first
commonRoutes.get("/tasks", userMiddleware, async (req, res) => {
    const tasks = await db.orm.public.Task.where({ user_id: req.body.userId })
        .orderBy((t) => t.id.desc())
        .all();
    const body: TaskListResponse = {
        tasks: tasks.map((task) => ({
            id: task.id,
            title: task.title,
            status: task.status as TaskStatus,
            submissionCount: task.submission_count,
            maxSubmissions: task.max_submissions,
            amount: task.amount.toString(),
        })),
    };
    res.status(200).json(body);
})

//TODO get nonce endpoint ,additionally storing the nonce in the db 
commonRoutes.get("/nonce", (req, res) => {
  // For now, we return a simple hardcoded or time-based string.
  const nonce = `Sign in to application decentralized fiverr at ${Date.now()}`;
  
  res.json({ nonce });
});

function isUniqueViolation(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    if ("sqlState" in error && error.sqlState === "23505") return true;
    return error instanceof Error && error.cause !== error && isUniqueViolation(error.cause);
}

export function createUserRouter(deps: AppDeps) {
    const router = Router();
    router.use(commonRoutes);
    router.post("/task", userMiddleware, async (req, res) => {
        const receiptSignature = createTaskInput.shape.signature.safeParse(req.body.signature);
        const userId: number = req.body.userId;
        const existing = (signature: string) => db.orm.public.Task.where({ signature }).first();
        const respondExisting = (task: { id: number; user_id: number }) => task.user_id === userId
            ? res.json({ id: task.id, alreadyCreated: true } satisfies CreateTaskResponse)
            : res.status(409).json({ message: "Payment signature already used" });
        try {
            if (receiptSignature.success) {
                const receipt = await existing(receiptSignature.data);
                if (receipt) return respondExisting(receipt);
            }
            const parsedData = createTaskInput.safeParse(req.body)
            if (!parsedData.success) {
                return res.status(411).json({ message: "invalid input", "err:": parsedData.error });
            }
            const amount = BigInt(Math.round(parsedData.data.totalBudgetSol * LAMPORTS_PER_SOL));
            if (amount / BigInt(parsedData.data.maxSubmissions) === 0n) {
                return res.status(411).json({ message: "budget too small for the number of votes" });
            }
            const { signature, maxSubmissions } = parsedData.data;

            const user = await db.orm.public.User.where({ id: userId }).first();
            if (!user) return res.status(404).json({ message: "User not found" });
            const funding = await deps.fundingVerifier.verify({ signature, payerAddress: user.address, expectedLamports: amount });
            if (!funding.ok) return res.status(402).json({ message: funding.reason });

            const task = await db.transaction(async (tx) => {
                const rewardPerVote = amount / BigInt(maxSubmissions);

                const newTask = await tx.orm.public.Task.create({
                    user_id: userId,
                    title: parsedData.data.title ?? "Select the most clickable thumbnail",
                    signature,
                    funding_mode: deps.payer.mode === "solana" ? "SOLANA" : "SIMULATED",
                    amount,
                    reward_per_vote: rewardPerVote,
                    max_submissions: maxSubmissions,
                    submission_count: 0,
                    done: false,
                    status: "ACTIVE",
                });
                const options = parsedData.data.options;
                await Promise.all(
                    options.map((opt) =>
                        tx.orm.public.Option.create({
                            task_id: newTask.id,
                            image_url: opt.imageUrl,
                        })
                    )
                );
                return newTask;
            });

            return res.json({ id: task.id, alreadyCreated: false } satisfies CreateTaskResponse);
        } catch (e) {
            if (receiptSignature.success && isUniqueViolation(e)) {
                const receipt = await existing(receiptSignature.data);
                if (receipt) return respondExisting(receipt);
            }
            return res.status(500).json({ message: "Failed to create task" });
        }
    })
    return router;
}
