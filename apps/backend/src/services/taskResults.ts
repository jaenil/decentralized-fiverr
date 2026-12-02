import type { TaskResultsResponse, TaskStatus } from "@repo/types";
import { db } from "../prisma/db";

/** Task results with per-option vote counts, or null when the task does not exist. */
export async function getTaskResults(
  taskId: number,
): Promise<TaskResultsResponse | null> {
  const task = await db.orm.public.Task.where({ id: taskId }).first();
  if (!task) return null;

  const options = await db.orm.public.Option.where({ task_id: taskId })
    .include("submissions")
    .all();

  const mapped = options.map((option) => ({
    id: option.id,
    image_url: option.image_url,
    task_id: option.task_id,
    voteCount: option.submissions.length,
  }));

  return {
    taskId: task.id,
    title: task.title,
    status: task.status as TaskStatus,
    submissionCount: task.submission_count,
    maxSubmissions: task.max_submissions,
    amount: task.amount.toString(),
    totalVotes: mapped.reduce((sum, option) => sum + option.voteCount, 0),
    options: mapped,
  };
}
