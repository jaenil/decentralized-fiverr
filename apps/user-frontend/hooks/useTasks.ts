"use client";
import { useState, useCallback, useRef, useEffect } from "react";
import { isAxiosError } from "axios";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  getPreSignedUrl,
  uploadToS3,
  createTask,
  getTaskResults,
  listTasks,
} from "@/lib/api";
import { loadToken } from "@/lib/auth";
import { imageValidation } from "@/lib/task-input";
import { payTaskBudget } from "@/lib/funding";
import {
  checkPendingTaskStorage,
  clearPendingTask,
  loadPendingTask,
  savePendingTask,
  type PendingTask,
} from "@/lib/pending-task";
import type {
  CreateTaskPayload,
  TaskListResponse,
  TaskResultsResponse,
} from "@repo/types";

// Match the backend's Express JSON body limit.
const MAX_CREATE_TASK_BYTES = 100 * 1024;
const MAX_SIGNATURE_SAMPLE = "1".repeat(88);

type WalletFunding = Pick<
  Parameters<typeof payTaskBudget>[0],
  "connection" | "treasuryAddress"
> & {
  getWallet: () => Parameters<typeof payTaskBudget>[0]["wallet"] | null;
};

type TaskAttempt = {
  address: string | null;
  signal: AbortSignal;
  assertCurrent: () => void;
};

let paymentBusy = false;

async function withPaymentLock<T>(run: () => Promise<T>): Promise<T> {
  const busy = () =>
    new Error("Task payment or recovery is already in progress.");
  if (navigator.locks) {
    return navigator.locks.request(
      "df-task-payment",
      { ifAvailable: true },
      (lock: Lock | null) => {
        if (!lock) throw busy();
        return run();
      },
    );
  }
  if (paymentBusy) throw busy();
  paymentBusy = true;
  try {
    return await run();
  } finally {
    paymentBusy = false;
  }
}

function paidTaskPayload(task: PendingTask): CreateTaskPayload {
  return {
    title: task.title,
    signature: task.signature,
    maxSubmissions: task.maxSubmissions,
    totalBudgetSol: task.totalBudgetSol,
    options: task.imageUrls.map((imageUrl) => ({ imageUrl })),
  };
}

async function createPaidTask(
  task: PendingTask,
  { signal, assertCurrent }: TaskAttempt,
) {
  const { id } = await createTask(paidTaskPayload(task), signal);
  assertCurrent();
  clearPendingTask(task);
  return id;
}

export function useTasks() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<number> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    const cancel = () => {
      generation.current += 1;
      controller.current?.abort();
    };
    const storage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === "df_token" ||
        event.key === "df_address"
      )
        cancel();
    };
    window.addEventListener("df:session-changed", cancel);
    window.addEventListener("df:session-expired", cancel);
    window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      cancel();
      window.removeEventListener("df:session-changed", cancel);
      window.removeEventListener("df:session-expired", cancel);
      window.removeEventListener("storage", storage);
    };
  }, []);

  const uploadImage = useCallback(
    async (file: File, signal?: AbortSignal): Promise<string> => {
      const { url } = await getPreSignedUrl(signal);
      await uploadToS3(url, file, signal);
      const source = new URL(url);
      const cloudfront = process.env.NEXT_PUBLIC_CLOUDFRONT_URL;
      return cloudfront
        ? `${cloudfront.replace(/\/$/, "")}${source.pathname}`
        : url.split("?")[0];
    },
    [],
  );

  const runTaskAttempt = useCallback(
    (
      run: (attempt: TaskAttempt) => Promise<number>,
      resuming = false,
    ): Promise<number> => {
      if (inFlight.current) return inFlight.current;
      const attempt = ++generation.current;
      const abort = new AbortController();
      controller.current = abort;

      const execute = async () => {
        setLoading(true);
        setError(null);
        try {
          const token = loadToken();
          const address = localStorage.getItem("df_address");
          const assertCurrent = () => {
            if (
              !mounted.current ||
              generation.current !== attempt ||
              token !== loadToken() ||
              address !== localStorage.getItem("df_address")
            ) {
              throw new Error(
                "Task creation cancelled because the session changed.",
              );
            }
          };
          return await run({ address, signal: abort.signal, assertCurrent });
        } catch (cause) {
          abort.abort();
          if (mounted.current) {
            const response = isAxiosError(cause) ? cause.response : undefined;
            const detail = response?.data?.message;
            const message =
              typeof detail === "string"
                ? detail
                : cause instanceof Error
                  ? cause.message
                  : "Failed to create task";
            setError(
              resuming && response?.status === 402
                ? `${message} If the payment never went through, discard and start again.`
                : message,
            );
          }
          throw cause;
        } finally {
          if (mounted.current) setLoading(false);
        }
      };

      inFlight.current = execute().finally(() => {
        inFlight.current = null;
        controller.current = null;
      });
      return inFlight.current;
    },
    [],
  );

  const submitTask = useCallback(
    (opts: {
      files: File[];
      title?: string;
      signature?: string;
      funding?: WalletFunding;
      maxSubmissions?: number;
      totalBudgetSol?: number;
    }): Promise<number> =>
      runTaskAttempt(async (attempt) => {
        if (opts.files.length < 2) throw new Error("Upload at least 2 images.");
        const problem = imageValidation(opts.files);
        if (problem) throw new Error(problem);
        const { address, assertCurrent, signal } = attempt;
        const upload = () =>
          Promise.all(opts.files.map((file) => uploadImage(file, signal)));
        const { funding, signature, title, totalBudgetSol, maxSubmissions } =
          opts;

        if (funding) {
          return withPaymentLock(async () => {
            assertCurrent();
            const requireWallet = () => {
              const wallet = funding.getWallet();
              if (
                !address ||
                wallet?.publicKey.toBase58() !== address ||
                !loadToken()
              ) {
                throw new Error(
                  "Connect the wallet you used to sign in before paying.",
                );
              }
              return wallet;
            };

            const payer = requireWallet().publicKey.toBase58();
            if (loadPendingTask(payer)) {
              throw new Error(
                "Finish creating your paid task before starting another.",
              );
            }
            const budget = totalBudgetSol ?? 1;
            const votes = maxSubmissions ?? 100;
            if (!(budget >= 0.001 && budget <= 100)) {
              throw new Error("Enter a budget between 0.001 and 100 SOL.");
            }
            if (!Number.isInteger(votes) || votes < 1 || votes > 1000) {
              throw new Error(
                "Enter a whole number of votes between 1 and 1000.",
              );
            }

            const imageUrls = await upload();
            assertCurrent();
            const wallet = requireWallet();
            const draft = {
              address: payer,
              title,
              imageUrls,
              maxSubmissions: votes,
              totalBudgetSol: budget,
            };
            const sample = { ...draft, signature: MAX_SIGNATURE_SAMPLE };
            const request = JSON.stringify(paidTaskPayload(sample));
            if (
              new TextEncoder().encode(request).byteLength >
              MAX_CREATE_TASK_BYTES
            ) {
              throw new Error(
                "Task details are too large to submit. Shorten the title and try again.",
              );
            }
            checkPendingTaskStorage(sample);
            const paymentSignature = await payTaskBudget({
              connection: funding.connection,
              treasuryAddress: funding.treasuryAddress,
              wallet,
              lamports: BigInt(Math.round(budget * LAMPORTS_PER_SOL)),
              onSignature: (paidSignature) =>
                savePendingTask({ ...draft, signature: paidSignature }),
            });
            assertCurrent();
            requireWallet();
            return createPaidTask(
              { ...draft, signature: paymentSignature },
              attempt,
            );
          });
        }

        if (!signature?.trim())
          throw new Error("Transaction signature required.");
        const imageUrls = await upload();
        assertCurrent();
        const { id } = await createTask(
          {
            title,
            signature,
            ...(maxSubmissions !== undefined && { maxSubmissions }),
            ...(totalBudgetSol !== undefined && { totalBudgetSol }),
            options: imageUrls.map((imageUrl) => ({ imageUrl })),
          },
          signal,
        );
        assertCurrent();
        return id;
      }),
    [runTaskAttempt, uploadImage],
  );

  const resumePendingTask = useCallback(
    (): Promise<number> =>
      runTaskAttempt(
        (attempt) =>
          withPaymentLock(async () => {
            attempt.assertCurrent();
            const task =
              attempt.address &&
              loadToken() &&
              loadPendingTask(attempt.address);
            if (!task)
              throw new Error("No pending task was found for this wallet.");
            return createPaidTask(task, attempt);
          }),
        true,
      ),
    [runTaskAttempt],
  );

  const discardPendingTask = useCallback(async () => {
    setError(null);
    try {
      const address = localStorage.getItem("df_address");
      const token = loadToken();
      if (!address || !token) return;
      const task = loadPendingTask(address);
      if (!task) return;
      await withPaymentLock(async () => {
        if (
          address === localStorage.getItem("df_address") &&
          token === loadToken()
        ) {
          clearPendingTask(task);
        }
      });
    } catch (cause) {
      if (mounted.current) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Failed to discard the task draft.",
        );
      }
    }
  }, []);

  const fetchResults = useCallback(
    async (taskId: number): Promise<TaskResultsResponse> => {
      setLoading(true);
      setError(null);
      try {
        return await getTaskResults(taskId);
      } catch (cause) {
        if (mounted.current)
          setError(
            cause instanceof Error ? cause.message : "Failed to fetch results",
          );
        throw cause;
      } finally {
        if (mounted.current) setLoading(false);
      }
    },
    [],
  );

  const fetchTaskList = useCallback(async (): Promise<TaskListResponse> => {
    setLoading(true);
    setError(null);
    try {
      return await listTasks();
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error ? cause.message : "Failed to load tasks",
        );
      throw cause;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);
  return {
    loading,
    error,
    uploadImage,
    submitTask,
    resumePendingTask,
    discardPendingTask,
    fetchResults,
    fetchTaskList,
  };
}
