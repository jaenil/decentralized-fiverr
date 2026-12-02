"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { parseTaskId } from "@/lib/task-input";
import { useTasks } from "@/hooks/useTasks";
import type { TaskSummary } from "@repo/types";

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-4xl font-bold">Dashboard</h1>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Create Task card */}
        <Link
          href="/dashboard/create"
          className="rounded-2xl border border-zinc-700 p-6 hover:bg-zinc-800 transition flex flex-col gap-2"
        >
          <span className="text-2xl">🎨</span>
          <h2 className="text-xl font-semibold">New Task</h2>
          <p className="text-zinc-400 text-sm">
            Upload thumbnail options and let workers vote on the best one.
          </p>
        </Link>

        {/* View Results card (user enters a task ID) */}
        <div className="rounded-2xl border border-zinc-700 p-6 flex flex-col gap-2">
          <span className="text-2xl">📊</span>
          <h2 className="text-xl font-semibold">View Results</h2>
          <TaskIdForm />
        </div>
      </div>

      <TaskList />
    </div>
  );
}

// The customer's own tasks, newest first
function TaskList() {
  const { fetchTaskList, error } = useTasks();
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);

  useEffect(() => {
    let active = true;
    fetchTaskList()
      .then((res) => {
        if (active) setTasks(res.tasks);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [fetchTaskList]);

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-2xl font-semibold">Your tasks</h2>
      {error && (
        <p role="alert" className="text-red-400">
          {error}
        </p>
      )}
      {tasks === null && !error && (
        <p role="status" className="text-zinc-400">
          Loading your tasks…
        </p>
      )}
      {tasks && tasks.length === 0 && (
        <p className="text-zinc-400">No tasks yet.</p>
      )}
      {tasks && tasks.length > 0 && (
        <ul className="flex flex-col gap-2">
          {tasks.map((task) => (
            <li key={task.id}>
              <Link
                href={`/dashboard/task/${task.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-700 px-4 py-3 hover:bg-zinc-800 transition"
              >
                <span className="font-medium">{task.title}</span>
                <span className="text-sm text-zinc-400">
                  {task.status} · {task.submissionCount} / {task.maxSubmissions}{" "}
                  votes
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Small inline form to navigate to a task results page
function TaskIdForm() {
  const [id, setId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const taskId = parseTaskId(id);
        if (taskId === null) {
          setError("Enter a positive whole-number task ID.");
          return;
        }
        setError(null);
        router.push(`/dashboard/task/${taskId}`);
      }}
      className="flex flex-wrap gap-2 mt-2"
    >
      <label htmlFor="task-id" className="sr-only">
        Task ID
      </label>
      <input
        id="task-id"
        className="min-w-0 flex-1 rounded-lg bg-zinc-800 px-3 py-2 placeholder-zinc-500 focus:outline-none"
        placeholder="Task ID"
        value={id}
        onChange={(e) => setId(e.target.value)}
      />
      <button
        type="submit"
        className="rounded-lg bg-indigo-600 px-4 py-2 font-semibold hover:bg-indigo-500 transition"
      >
        Go
      </button>
      {error && (
        <p role="alert" className="w-full text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}
