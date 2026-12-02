import { db } from "../prisma/db";

export type TaskWithOptions = {
    id: number;
    amount: bigint;
    reward_per_vote: bigint;
    max_submissions: number;
    submission_count: number;
    done: boolean;
    status: "ACTIVE" | "COMPLETED" | "EXHAUSTED";
    signature: string;
    title: string;
    user_id: number;
    options: {
        id: number;
        image_url: string;
        task_id: number;
    }[];
} | null;

// Pure read: the lowest-id ACTIVE task this worker has not voted on and that still has room for votes.
// Accepts `db` or a transaction `tx`. At-cap tasks are skipped in JS (the ORM has no column-to-column
// comparison) and never written to; the submission route is what marks tasks COMPLETED.
export const getNextTask = async (
    client: Pick<typeof db, "orm">,
    workerId: number,
): Promise<TaskWithOptions> => {
    const tasks = await client.orm.public.Task
        .where({ done: false, status: "ACTIVE" })
        .where((t) => t.submissions.none((s) => s.worker_id.eq(workerId)))
        .include("options")
        .orderBy((t) => t.id.asc())
        .all();

    return tasks.find((task) => task.submission_count < task.max_submissions) ?? null;
};
