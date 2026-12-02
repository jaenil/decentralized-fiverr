import { describe, it, expect, beforeAll } from 'vitest';
import axios from 'axios';
import 'dotenv/config';
import { createWallet, signedWorkerSignup, signupUser, signupWorker } from './helpers/auth';
import bs58 from 'bs58';
import { Client } from 'pg';

const API_URL = process.env.API_URL || 'http://localhost:3000/v1';
const http = axios.create({ validateStatus: () => true });

const LAMPORTS_PER_SOL = 1_000_000_000;
const EXPECTED_SUBMISSION_REWARD = Math.floor(0.01 * LAMPORTS_PER_SOL); // 10,000,000

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const createTask = async (token: string): Promise<{ taskId: number }> => {
  const res = await http.post(
    `${API_URL}/users/task`,
    {
      title: 'Next-task determinism',
      signature: `next_sig_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      options: [
        { imageUrl: 'https://example.com/next-1.jpg' },
        { imageUrl: 'https://example.com/next-2.jpg' },
      ],
    },
    { headers: auth(token) },
  );
  if (res.status !== 200) throw new Error(`createTask failed: ${JSON.stringify(res.data)}`);
  return { taskId: res.data.id };
};

// POST /workers/submission on the task's first option.
const vote = (token: string, task: { id: number; options: { id: number }[] }) =>
  http.post(
    `${API_URL}/workers/submission`,
    { taskId: task.id, optionId: task.options[0].id },
    { headers: auth(token) },
  );

describe('Workers API — End-to-End', () => {
  let workerToken: string;
  let workerWalletId: string;
  const workerWallet = createWallet();

  let seededTaskId: number;
  let seededOptionId: number;

  // ─── SEED PREREQUISITE DATA ────────────────────────────────────────────────
  beforeAll(async () => {
    const user = await signupUser();
    const taskRes = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'Worker Suite Seed Task',
        signature: `seed_sig_${Date.now()}`,
        options: [
          { imageUrl: 'https://seed.example.com/opt-1.jpg' },
          { imageUrl: 'https://seed.example.com/opt-2.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${user.token}` } }
    );

    if (taskRes.status !== 200) {
      throw new Error(`Seed task creation failed: ${JSON.stringify(taskRes.data)}`);
    }
    seededTaskId = taskRes.data.id;

    const detailRes = await http.get(`${API_URL}/users/task`, {
      params: { taskId: seededTaskId },
      headers: { Authorization: `Bearer ${user.token}` },
    });
    seededOptionId = detailRes.data.options[0].id;
  });

  // ─── 1. SIGNUP ─────────────────────────────────────────────────────────────

  it('POST /workers/signup — happy path: creates a worker and returns a valid JWT', async () => {
    workerWalletId = bs58.encode(workerWallet.publicKey);
    const res = await http.post(`${API_URL}/workers/signup`, await signedWorkerSignup(workerWallet));

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('token');
    expect(typeof res.data.token).toBe('string');
    expect(res.data.token.length).toBeGreaterThan(20);

    workerToken = res.data.token;
  });

  it('POST /workers/signup — upsert: same walletId returns new JWT without errors', async () => {
    const res = await http.post(`${API_URL}/workers/signup`, await signedWorkerSignup(workerWallet));

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('token');
    workerToken = res.data.token;
  });

  it('POST /workers/signup — missing address, nonce and signature: returns 400 Bad Request', async () => {
    const res = await http.post(`${API_URL}/workers/signup`, {});
    expect(res.status).toBe(400);
    expect(res.data.message).toBe('address, nonce, and signature are required');
  });

  it('POST /workers/signup — invalid signature: returns 401 Unauthorized', async () => {
    const payload = await signedWorkerSignup(workerWallet);
    payload.signature = bs58.encode(new Uint8Array(64).fill(1));
    const res = await http.post(`${API_URL}/workers/signup`, payload);
    expect(res.status).toBe(401);
  });

  // ─── 2. GET NEXT TASK ───────────────────────────────────────────────────────

  it('GET /workers/nextTask — happy path: returns a task with options', async () => {
    const res = await http.get(`${API_URL}/workers/nextTask`, {
      headers: { Authorization: `Bearer ${workerToken}` },
    });

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('task');
    expect(res.data.task).toHaveProperty('id');
    expect(res.data.task).toHaveProperty('title');
    expect(Array.isArray(res.data.task.options)).toBe(true);
    expect(res.data.task.options.length).toBeGreaterThanOrEqual(2);
  });

  it('GET /workers/nextTask — no auth header: returns 401', async () => {
    const res = await http.get(`${API_URL}/workers/nextTask`);
    expect(res.status).toBe(401);
  });

  it('GET /workers/nextTask — bad token: returns 403', async () => {
    const res = await http.get(`${API_URL}/workers/nextTask`, {
      headers: { Authorization: 'Bearer bad.token.string' },
    });
    expect(res.status).toBe(403);
  });

  it('GET /workers/nextTask — role isolation: user token returns 403', async () => {
    const user = await signupUser();
    const res = await http.get(`${API_URL}/workers/nextTask`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    expect(res.status).toBe(403);
  });

  // ─── 3. GET BALANCE (INITIAL) ──────────────────────────────────────────────

  it('GET /workers/balance — initial state: pending_amount = "0", locked_amount = "0"', async () => {
    const res = await http.get(`${API_URL}/workers/balance`, {
      headers: { Authorization: `Bearer ${workerToken}` },
    });

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('pendingAmount');
    expect(res.data).toHaveProperty('lockedAmount');
    expect(res.data.pendingAmount).toBe('0');
    expect(res.data.lockedAmount).toBe('0');
  });

  it('GET /workers/balance — no auth header: returns 401', async () => {
    const res = await http.get(`${API_URL}/workers/balance`);
    expect(res.status).toBe(401);
  });

  // ─── 4. SUBMISSION VALIDATION & EXECUTION ───────────────────────────────────

  it('POST /workers/submission — missing optionId: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: seededTaskId },
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(411);
    expect(res.data.message).toBe('invalid input');
  });

  it('POST /workers/submission — missing taskId: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { optionId: seededOptionId },
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(411);
  });

  it('POST /workers/submission — non-numeric taskId: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: 'not-a-number', optionId: seededOptionId },
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(411);
  });

  it('POST /workers/submission — non-existent taskId: returns 404 Task not found', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: 999999999, optionId: seededOptionId },
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(404);
    expect(res.data.message).toBe('Task not found');
  });

  it('POST /workers/submission — option does not belong to task: returns 404', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: seededTaskId, optionId: 999999999 }, // option does not match task_id
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(404);
    expect(res.data.message).toBe('Option not found for this task');
  });

  it('POST /workers/submission — no auth header: returns 401', async () => {
    const res = await http.post(`${API_URL}/workers/submission`, {
      taskId: seededTaskId,
      optionId: seededOptionId,
    });

    expect(res.status).toBe(401);
  });

  it('POST /workers/submission — happy path: creates submission and returns nextTask', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: seededTaskId, optionId: seededOptionId },
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('submissionId');
    expect(typeof res.data.submissionId).toBe('number');
    expect('nextTask' in res.data).toBe(true);
  });

  it('POST /workers/submission — duplicate submission: returns 409 Already voted', async () => {
    const res = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: seededTaskId, optionId: seededOptionId },
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(409);
    expect(res.data).toEqual({ message: 'Already voted on this task' });
  });

  // ─── 5. BALANCE & PAYOUT LIFECYCLE ─────────────────────────────────────────

  it('GET /workers/balance — after 1 submission: pendingAmount = 10,000,000 lamports', async () => {
    const res = await http.get(`${API_URL}/workers/balance`, {
      headers: { Authorization: `Bearer ${workerToken}` },
    });

    expect(res.status).toBe(200);
    expect(res.data.pendingAmount).toBe(EXPECTED_SUBMISSION_REWARD.toString());
    expect(res.data.lockedAmount).toBe('0');
  });

  it('POST /workers/payout — no auth header: returns 401', async () => {
    const res = await http.post(`${API_URL}/workers/payout`);
    expect(res.status).toBe(401);
  });

  it('POST /workers/payout — happy path: moves pending into locked amount', async () => {
    const res = await http.post(
      `${API_URL}/workers/payout`,
      {},
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(200);
    expect(res.data.message).toBe('Payout initiated');
    expect(res.data.amount).toBe(EXPECTED_SUBMISSION_REWARD.toString());
    expect(res.data).toHaveProperty('signature');
  });

  it('GET /workers/balance — after payout: pendingAmount = "0", lockedAmount = 10,000,000', async () => {
    const res = await http.get(`${API_URL}/workers/balance`, {
      headers: { Authorization: `Bearer ${workerToken}` },
    });

    expect(res.status).toBe(200);
    expect(res.data.pendingAmount).toBe('0');
    expect(res.data.lockedAmount).toBe(EXPECTED_SUBMISSION_REWARD.toString());
  });

  it('POST /workers/payout — when pending is 0: initiates payout with amount "0"', async () => {
    const res = await http.post(
      `${API_URL}/workers/payout`,
      {},
      { headers: { Authorization: `Bearer ${workerToken}` } }
    );

    expect(res.status).toBe(200);
    expect(res.data.amount).toBe('0');
  });

  // ─── 6. MULTI-WORKER ISOLATION ─────────────────────────────────────────────

  it('Two distinct workers can independently submit on the same task', async () => {
    const user = await signupUser();
    const taskRes = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'Multi-worker Task',
        signature: `multi_sig_${Date.now()}`,
        options: [
          { imageUrl: 'https://example.com/multi-1.jpg' },
          { imageUrl: 'https://example.com/multi-2.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${user.token}` } }
    );
    const multiTaskId = taskRes.data.id;

    const detailRes = await http.get(`${API_URL}/users/task`, {
      params: { taskId: multiTaskId },
      headers: { Authorization: `Bearer ${user.token}` },
    });
    const multiOptionId = detailRes.data.options[0].id;

    const [workerA, workerB] = await Promise.all([signupWorker(), signupWorker()]);

    const [resA, resB] = await Promise.all([
      http.post(
        `${API_URL}/workers/submission`,
        { taskId: multiTaskId, optionId: multiOptionId },
        { headers: { Authorization: `Bearer ${workerA.token}` } }
      ),
      http.post(
        `${API_URL}/workers/submission`,
        { taskId: multiTaskId, optionId: multiOptionId },
        { headers: { Authorization: `Bearer ${workerB.token}` } }
      ),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(resA.data.submissionId).not.toBe(resB.data.submissionId);
  });

  it('POST /workers/submission — reward follows the task budget: 0.5 SOL over 10 votes credits 50,000,000', async () => {
    const user = await signupUser();
    const taskRes = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'Custom budget task',
        signature: `budget_sig_${Date.now()}`,
        totalBudgetSol: 0.5,
        maxSubmissions: 10,
        options: [
          { imageUrl: 'https://example.com/budget-1.jpg' },
          { imageUrl: 'https://example.com/budget-2.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${user.token}` } }
    );
    expect(taskRes.status).toBe(200);
    const detailRes = await http.get(`${API_URL}/users/task`, {
      params: { taskId: taskRes.data.id },
      headers: { Authorization: `Bearer ${user.token}` },
    });
    const worker = await signupWorker();
    const sub = await http.post(
      `${API_URL}/workers/submission`,
      { taskId: taskRes.data.id, optionId: detailRes.data.options[0].id },
      { headers: { Authorization: `Bearer ${worker.token}` } }
    );
    expect(sub.status).toBe(200);
    const balance = await http.get(`${API_URL}/workers/balance`, {
      headers: { Authorization: `Bearer ${worker.token}` },
    });
    expect(balance.data.pendingAmount).toBe('50000000');
  });

  // ─── 7. NEXT TASK DETERMINISM ──────────────────────────────────────────────

  it('GET /workers/nextTask — reading is repeatable and changes nothing', async () => {
    const user = await signupUser();
    const worker = await signupWorker();
    await createTask(user.token);
    const before = await http.get(`${API_URL}/users/tasks`, { headers: auth(user.token) });
    const reads = await Promise.all([1, 2, 3].map(() => http.get(`${API_URL}/workers/nextTask`, { headers: auth(worker.token) })));
    expect(new Set(reads.map((r) => r.data.task.id)).size).toBe(1);
    const after = await http.get(`${API_URL}/users/tasks`, { headers: auth(user.token) });
    expect(after.data).toEqual(before.data);
  });

  it('GET /workers/nextTask — serves tasks oldest first and ends with 404', async () => {
    const user = await signupUser();
    const worker = await signupWorker();
    const a = await createTask(user.token);
    const b = await createTask(user.token);
    // Older tasks from other tests share the database, so assert ordering, not absolute ids.
    const seen: number[] = [];
    for (;;) {
      const res = await http.get(`${API_URL}/workers/nextTask`, { headers: auth(worker.token) });
      if (res.status === 404) break;
      expect(res.status).toBe(200);
      if (seen.length) expect(res.data.task.id).toBeGreaterThan(seen[seen.length - 1]);
      seen.push(res.data.task.id);
      await vote(worker.token, res.data.task);
    }
    expect(seen).toContain(a.taskId);
    expect(seen).toContain(b.taskId);
    expect(seen.indexOf(a.taskId)).toBeLessThan(seen.indexOf(b.taskId));
    // Nothing was mutated by reading: the owner's tasks are still ACTIVE with exactly one vote each.
    const list = await http.get(`${API_URL}/users/tasks`, { headers: auth(user.token) });
    for (const t of list.data.tasks) expect(t).toMatchObject({ status: 'ACTIVE', submissionCount: 1 });
  });

  it('GET /workers/nextTask — skips an at-cap task without serving or mutating it', async () => {
    const user = await signupUser();
    const worker = await signupWorker();
    const capped = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'At-cap task',
        signature: `cap_sig_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        maxSubmissions: 1,
        options: [{ imageUrl: 'https://example.com/cap-1.jpg' }, { imageUrl: 'https://example.com/cap-2.jpg' }],
      },
      { headers: auth(user.token) },
    );
    expect(capped.status).toBe(200);
    const cappedId: number = capped.data.id;
    const later = await createTask(user.token);

    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    try {
      // Inconsistent row on purpose: counter at the cap, but still ACTIVE and not done.
      await pg.query('UPDATE "Task" SET submission_count = max_submissions WHERE id = $1', [cappedId]);
      const snapshot = async () =>
        (await pg.query('SELECT done, status::text AS status, submission_count, max_submissions FROM "Task" WHERE id = $1', [cappedId])).rows[0];
      const seeded = await snapshot();
      expect(seeded).toMatchObject({ done: false, status: 'ACTIVE' });

      const seen: number[] = [];
      for (;;) {
        const res = await http.get(`${API_URL}/workers/nextTask`, { headers: auth(worker.token) });
        if (res.status === 404) break;
        expect(res.status).toBe(200);
        seen.push(res.data.task.id);
        expect((await vote(worker.token, res.data.task)).status).toBe(200);
      }
      expect(seen).toContain(later.taskId);
      expect(seen).not.toContain(cappedId);
      expect(await snapshot()).toEqual(seeded);
    } finally {
      await pg.end();
    }
  });
  it('POST /workers/submission — at-cap task still ACTIVE: returns 400 and heals it to COMPLETED', async () => {
    const user = await signupUser();
    const worker = await signupWorker();
    const created = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'At-cap heal task',
        signature: `heal_sig_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        maxSubmissions: 2,
        options: [{ imageUrl: 'https://example.com/heal-1.jpg' }, { imageUrl: 'https://example.com/heal-2.jpg' }],
      },
      { headers: auth(user.token) },
    );
    expect(created.status).toBe(200);
    const taskId: number = created.data.id;
    const detail = await http.get(`${API_URL}/users/task`, { params: { taskId }, headers: auth(user.token) });
    const optionId: number = detail.data.options[0].id;

    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    try {
      // Inconsistent legacy row on purpose: counter at the cap, but still ACTIVE and not done.
      await pg.query('UPDATE "Task" SET submission_count = max_submissions WHERE id = $1', [taskId]);
      const snapshot = async () =>
        (await pg.query('SELECT done, status::text AS status, submission_count FROM "Task" WHERE id = $1', [taskId])).rows[0];
      expect(await snapshot()).toEqual({ done: false, status: 'ACTIVE', submission_count: 2 });

      const res = await http.post(`${API_URL}/workers/submission`, { taskId, optionId }, { headers: auth(worker.token) });
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ message: 'Task already completed' });

      expect(await snapshot()).toEqual({ done: true, status: 'COMPLETED', submission_count: 2 });
      const balance = await http.get(`${API_URL}/workers/balance`, { headers: auth(worker.token) });
      expect(balance.data.pendingAmount).toBe('0');
    } finally {
      await pg.end();
    }
  });
});
