"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import type { AppConfigResponse } from "@repo/types";
import { useRouter } from "next/navigation";
import { useTasks } from "@/hooks/useTasks";
import ImageUploader from "@/components/ImageUploader";
import { getConfig } from "@/lib/api";
import { loadToken } from "@/lib/auth";
import { loadPendingTask, subscribePendingTask } from "@/lib/pending-task";
import { parseBudgetSol, parseMaxVotes } from "@/lib/task-input";

function hasPendingTask(): boolean {
  try {
    const address = localStorage.getItem("df_address");
    return Boolean(address && loadToken() && loadPendingTask(address));
  } catch {
    return false;
  }
}

export default function CreateTaskPage() {
  const router = useRouter();
  const { submitTask, resumePendingTask, discardPendingTask, loading, error } =
    useTasks();
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const walletRef = useRef(publicKey ? { publicKey, sendTransaction } : null);
  useLayoutEffect(() => {
    walletRef.current = publicKey ? { publicKey, sendTransaction } : null;
  }, [publicKey, sendTransaction]);

  const pending = useSyncExternalStore(
    subscribePendingTask,
    hasPendingTask,
    () => false,
  );
  const [config, setConfig] = useState<AppConfigResponse | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getConfig(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.paymentsMode === "solana" && !result.treasuryAddress) {
          setConfigError("The payment treasury is unavailable.");
        } else {
          setConfig(result);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setConfigError(
            "Could not load payment settings. Reload the page to try again.",
          );
      });
    return () => controller.abort();
  }, []);

  const [title, setTitle] = useState("");
  const [signature, setSignature] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [budget, setBudget] = useState("1");
  const [votes, setVotes] = useState("100");
  const [inputError, setInputError] = useState<string | null>(null);

  const solana = config?.paymentsMode === "solana";
  const parsedBudget = parseBudgetSol(budget);
  const message = configError ?? inputError ?? error;
  const navigateToTask = async (create: () => Promise<number>) => {
    try {
      const taskId = await create();
      router.push(`/dashboard/task/${taskId}`);
    } catch {
      // The hook displays the error.
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || (pending && solana)) return;
    const totalBudgetSol = parsedBudget;
    const maxSubmissions = parseMaxVotes(votes);
    if (totalBudgetSol === null) {
      setInputError("Enter a budget between 0.001 and 100 SOL.");
      return;
    }
    if (maxSubmissions === null) {
      setInputError("Enter a whole number of votes between 1 and 1000.");
      return;
    }
    setInputError(null);

    const treasuryAddress = config.treasuryAddress;
    await navigateToTask(() =>
      submitTask({
        files,
        title,
        signature,
        totalBudgetSol,
        maxSubmissions,
        funding:
          solana && treasuryAddress
            ? {
                connection,
                treasuryAddress,
                getWallet: () => walletRef.current,
              }
            : undefined,
      }),
    );
  };

  return (
    <div className="max-w-2xl mx-auto flex flex-col gap-8">
      <h1 className="text-3xl font-bold">Create a Task</h1>

      {message && (
        <p role="alert" className="text-red-400">
          {message}
        </p>
      )}

      {!config && !configError && (
        <p role="status">Loading payment settings…</p>
      )}

      {config && solana && pending ? (
        <section className="rounded-xl border border-zinc-700 p-4">
          <p>You paid for a task that was not created.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={loading}
              onClick={() => void navigateToTask(resumePendingTask)}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-semibold hover:bg-indigo-500 disabled:opacity-50"
            >
              Finish creating it
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void discardPendingTask()}
              className="rounded-lg border border-zinc-600 px-4 py-2 hover:bg-zinc-800 disabled:opacity-50"
            >
              Discard
            </button>
          </div>
        </section>
      ) : (
        config && (
          <form onSubmit={handleSubmit} className="flex flex-col gap-6">
            {/* Task title */}
            <div className="flex flex-col gap-2">
              <label htmlFor="task-title" className="text-sm text-zinc-400">
                Title (optional)
              </label>
              <input
                className="rounded-lg bg-zinc-800 px-4 py-2 placeholder-zinc-500 focus:outline-none"
                id="task-title"
                placeholder="Select the most clickable thumbnail"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            {!solana && (
              <div className="flex flex-col gap-2">
                <label
                  htmlFor="task-signature"
                  className="text-sm text-zinc-400"
                >
                  Solana Transaction Signature
                </label>
                <input
                  className="rounded-lg bg-zinc-800 px-4 py-2 placeholder-zinc-500 focus:outline-none font-mono text-sm"
                  id="task-signature"
                  placeholder="manual-test-001"
                  aria-describedby="task-signature-help"
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                  required
                />
                <p id="task-signature-help" className="text-sm text-zinc-400">
                  Local testing: any unique text works, for example
                  manual-test-001. Each value funds one task.
                </p>
              </div>
            )}

            <div className="flex gap-4">
              <div className="flex flex-1 flex-col gap-2">
                <label htmlFor="task-budget" className="text-sm text-zinc-400">
                  Budget (SOL)
                </label>
                <input
                  className="rounded-lg bg-zinc-800 px-4 py-2 focus:outline-none"
                  id="task-budget"
                  inputMode="decimal"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                />
              </div>
              <div className="flex flex-1 flex-col gap-2">
                <label htmlFor="task-votes" className="text-sm text-zinc-400">
                  Number of votes
                </label>
                <input
                  className="rounded-lg bg-zinc-800 px-4 py-2 focus:outline-none"
                  id="task-votes"
                  inputMode="numeric"
                  value={votes}
                  onChange={(e) => setVotes(e.target.value)}
                />
              </div>
            </div>

            {/* Image options upload */}
            <div className="flex flex-col gap-2">
              <label className="text-sm text-zinc-400">
                Thumbnail Options (min 2)
              </label>
              <ImageUploader files={files} onChange={setFiles} />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="rounded-xl bg-indigo-600 py-3 font-semibold hover:bg-indigo-500 disabled:opacity-50 transition"
            >
              {loading
                ? "Uploading & Creating…"
                : solana
                  ? parsedBudget === null
                    ? "Pay & create task"
                    : `Pay ${parsedBudget} SOL & create task`
                  : "Create Task"}
            </button>
          </form>
        )
      )}
    </div>
  );
}
