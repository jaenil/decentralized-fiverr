"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTasks } from "@/hooks/useTasks";
import ImageUploader from "@/components/ImageUploader";
import { parseBudgetSol, parseMaxVotes } from "@/lib/task-input";

export default function CreateTaskPage() {
  const router = useRouter();
  const { submitTask, loading, error } = useTasks();

  const [title, setTitle] = useState("");
  const [signature, setSignature] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [budget, setBudget] = useState("1");
  const [votes, setVotes] = useState("100");
  const [inputError, setInputError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const totalBudgetSol = parseBudgetSol(budget);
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

    try {
      const taskId = await submitTask({
        files,
        title,
        signature,
        totalBudgetSol,
        maxSubmissions,
      });
      router.push(`/dashboard/task/${taskId}`);
    } catch {
      // error already set by hook
    }
  };

  return (
    <div className="max-w-2xl mx-auto flex flex-col gap-8">
      <h1 className="text-3xl font-bold">Create a Task</h1>

      {(inputError ?? error) && (
        <p role="alert" className="text-red-400">
          {inputError ?? error}
        </p>
      )}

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

        {/* Solana tx signature */}
        <div className="flex flex-col gap-2">
          <label htmlFor="task-signature" className="text-sm text-zinc-400">
            Solana Transaction Signature
          </label>
          <input
            className="rounded-lg bg-zinc-800 px-4 py-2 placeholder-zinc-500 focus:outline-none font-mono text-sm"
            id="task-signature"
            placeholder="Paste your confirmed tx signature"
            value={signature}
            onChange={(e) => setSignature(e.target.value)}
            required
          />
        </div>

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
          {loading ? "Uploading & Creating…" : "Create Task"}
        </button>
      </form>
    </div>
  );
}
