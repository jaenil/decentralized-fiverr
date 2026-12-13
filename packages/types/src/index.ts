// ─── Auth ─────────────────────────────────────────────────────────────────

export interface AuthResponse {
  token: string;
}

// ─── S3 ───────────────────────────────────────────────────────────────────

export interface PreSignedUrlResponse {
  url: string;
  key: string;
  publicUrl: string;
}

// ─── Task ─────────────────────────────────────────────────────────────────

export interface CreateTaskPayload {
  title?: string;
  signature: string;
  options: { imageUrl: string }[];
  maxSubmissions?: number;
  totalBudgetSol?: number;
}

export interface AppConfigResponse {
  paymentsMode: "simulated" | "solana";
  treasuryAddress: string | null;
}

export interface CreateTaskResponse {
  id: number;
  alreadyCreated: boolean;
}

export type TaskStatus = "ACTIVE" | "COMPLETED" | "EXHAUSTED";

export interface OptionResult {
  id: number;
  image_url: string;
  task_id: number;
  voteCount: number;
}

export interface TaskResultsResponse {
  taskId: number;
  title: string;
  status: TaskStatus;
  submissionCount: number;
  maxSubmissions: number;
  /** lamports as string */
  amount: string;
  totalVotes: number;
  options: OptionResult[];
}

export interface TaskSummary {
  id: number;
  title: string;
  status: TaskStatus;
  submissionCount: number;
  maxSubmissions: number;
  /** lamports as string */
  amount: string;
}

export interface TaskListResponse {
  tasks: TaskSummary[];
}

// ─── Worker API types ──────────────────────────────────────────────────────

/**
 * All bigint fields from Postgres are transmitted over JSON as strings.
 * Do not cast to Number — use BigInt() or lamportsToSol() from @repo/config.
 */

export interface WorkerSignupResponse {
  token: string;
}

/** A single option (image) within a task. */
export interface TaskOption {
  id: number;
  /** CloudFront/S3 URL */
  image_url: string;
  task_id: number;
}

/**
 * Task shape returned by GET /nextTask and POST /submission.
 * `amount` is a Postgres bigint transmitted as a string.
 */
export interface WorkerTask {
  id: number;
  title: string;
  options: TaskOption[];
  user_id: number;
  /** Wire type: string (bigint serialized by JSON). Use lamportsToSol() to display. */
  amount: string;
}

export interface NextTaskResponse {
  task: WorkerTask;
}

export interface SubmissionResponse {
  submissionId: number;
  /** null when no further tasks remain for this worker. */
  nextTask: WorkerTask | null;
}

/**
 * Balance shape from GET /balance.
 * All fields are Postgres bigints transmitted as strings over JSON.
 */
export interface WorkerBalanceResponse {
  /** Earned but not yet paid out. Wire type: string. */
  pendingAmount: string;
  /** Currently being processed in a payout. Wire type: string. */
  lockedAmount: string;
  /** Lifetime confirmed payouts, in lamports. */
  paidAmount: string;
}

export type PayoutStatus = "PROCESSING" | "DONE" | "FAILED";

export interface PayoutRecord {
  id: number;
  status: PayoutStatus;
  amount: string;
  signature: string | null;
  failureReason: string | null;
}

export type PayoutResponse = PayoutRecord;
export interface PayoutListResponse {
  payouts: PayoutRecord[];
}
