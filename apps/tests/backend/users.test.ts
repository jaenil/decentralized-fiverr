import { describe, it, expect } from 'vitest';
import axios from 'axios';
import 'dotenv/config';
import { createWallet, signedSignup, signupUser, signupWorker } from './helpers/auth';

const API_URL = process.env.API_URL || 'http://localhost:3000/v1';

// Axios instance that never throws on non-2xx statuses
const http = axios.create({ validateStatus: () => true });

describe('Users API — End-to-End', () => {
  let userToken: string;
  const userWallet = createWallet();
  let createdTaskId: number;

  // ─── 1. SIGNUP ─────────────────────────────────────────────────────────────

  it('POST /users/signup — happy path: creates a user and returns a valid JWT', async () => {
    const res = await http.post(`${API_URL}/users/signup`, await signedSignup(userWallet, 'E2E User'));

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('token');
    expect(typeof res.data.token).toBe('string');
    expect(res.data.token.length).toBeGreaterThan(20);

    userToken = res.data.token;
  });

  it('POST /users/signup — upsert: same signed wallet updates name and returns new JWT', async () => {
    const res = await http.post(`${API_URL}/users/signup`, await signedSignup(userWallet, 'Updated Name'));

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('token');
    userToken = res.data.token; // Refresh token
  });

  it('POST /users/signup — missing address, nonce and signature: returns 400 Bad Request', async () => {
    const res = await http.post(`${API_URL}/users/signup`, {
      name: 'User Without Address',
    });

    expect(res.status).toBe(400);
    expect(res.data.message).toBe('address, nonce, and signature are required');
  });

  // ─── 2. PRESIGNED URL ───────────────────────────────────────────────────────

  it('GET /users/preSignedUrl — returns unique keys with the correct extension and signs the content type', async () => {
    const bucket = process.env.S3_BUCKET || 'decentralized-fiverr-jp';
    const region = process.env.AWS_REGION || 'ap-south-1';
    const defaultBase = `https://${bucket}.s3.${region}.amazonaws.com`;
    const publicBase = (process.env.PUBLIC_IMAGE_BASE_URL || defaultBase).replace(/\/+$/, '');
    const keys = new Set<string>();
    for (const [contentType, extension] of [
      ['image/png', 'png'],
      ['image/jpeg', 'jpg'],
      ['image/webp', 'webp'],
      ['image/png', 'png'],
    ]) {
      const res = await http.get(`${API_URL}/users/preSignedUrl`, {
        params: { contentType },
        headers: auth(userToken),
      });

      expect(res.status).toBe(200);
      expect(res.data.key).toMatch(/^\d+\/[0-9a-f-]{36}\.(png|jpg|webp)$/);
      expect(res.data.key.endsWith(`.${extension}`)).toBe(true);
      expect(res.data.publicUrl).toBe(`${publicBase}/${res.data.key}`);
      const uploadUrl = new URL(res.data.url);
      expect(uploadUrl.origin).toBe(defaultBase);
      expect(uploadUrl.pathname).toBe(`/${res.data.key}`);
      expect(uploadUrl.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
      keys.add(res.data.key);
    }
    expect(keys.size).toBe(4);
  });

  it('GET /users/preSignedUrl — leaves the checksum unset for a body supplied by the browser', async () => {
    const res = await http.get(`${API_URL}/users/preSignedUrl`, {
      params: { contentType: 'image/png' },
      headers: auth(userToken),
    });

    expect(res.status).toBe(200);
    const search = new URL(res.data.url).searchParams;
    expect(search.get('X-Amz-SignedHeaders')).toBe('content-type;host');
    expect([...search.keys()].filter((key) => key.toLowerCase().includes('checksum'))).toEqual([]);
  });

  it('GET /users/preSignedUrl — rejects unsupported or missing content types with 411', async () => {
    for (const params of [{ contentType: 'image/gif' }, { contentType: 'image/JPEG' }, {}]) {
      const res = await http.get(`${API_URL}/users/preSignedUrl`, {
        params,
        headers: auth(userToken),
      });
      expect(res.status).toBe(411);
    }
  });

  it('GET /users/preSignedUrl — no auth header: returns 401', async () => {
    const res = await http.get(`${API_URL}/users/preSignedUrl`);
    expect(res.status).toBe(401);
    expect(res.data.message).toMatch(/no token/i);
  });

  it('GET /users/preSignedUrl — bad token: returns 403', async () => {
    const res = await http.get(`${API_URL}/users/preSignedUrl`, {
      headers: { Authorization: 'Bearer invalid.token.payload' },
    });
    expect(res.status).toBe(403);
  });

  it('GET /users/preSignedUrl — missing "Bearer" prefix: returns 401', async () => {
    const res = await http.get(`${API_URL}/users/preSignedUrl`, {
      headers: { Authorization: userToken },
    });
    expect(res.status).toBe(401);
  });

  it('GET /users/preSignedUrl — role isolation: worker token returns 403', async () => {
    const worker = await signupWorker();
    const res = await http.get(`${API_URL}/users/preSignedUrl`, {
      headers: { Authorization: `Bearer ${worker.token}` },
    });
    expect(res.status).toBe(403);
  });

  // ─── 3. CREATE TASK ─────────────────────────────────────────────────────────

  it('POST /users/task — happy path: creates task with 2 options and returns { id }', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'Select best thumbnail',
        signature: crypto.randomUUID(),
        options: [
          { imageUrl: 'https://example.com/thumb1.jpg' },
          { imageUrl: 'https://example.com/thumb2.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('id');
    expect(typeof res.data.id).toBe('number');
    createdTaskId = res.data.id;
  });

  it('POST /users/task — 3 options: succeeds (minimum is 2)', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        title: 'Select best of 3',
        signature: crypto.randomUUID(),
        options: [
          { imageUrl: 'https://example.com/opt1.jpg' },
          { imageUrl: 'https://example.com/opt2.jpg' },
          { imageUrl: 'https://example.com/opt3.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('id');
  });

  it('POST /users/task — no title: defaults title and succeeds (200)', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        signature: crypto.randomUUID(),
        options: [
          { imageUrl: 'https://example.com/a.jpg' },
          { imageUrl: 'https://example.com/b.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty('id');
  });

  it('POST /users/task — only 1 option: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        signature: 'sig_one',
        options: [{ imageUrl: 'https://example.com/single.jpg' }],
      },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(411);
    expect(res.data.message).toBe('invalid input');
  });

  it('POST /users/task — empty options array: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      { signature: 'sig_empty', options: [] },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(411);
  });

  it('POST /users/task — missing signature: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        options: [
          { imageUrl: 'https://example.com/1.jpg' },
          { imageUrl: 'https://example.com/2.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(411);
  });

  it('POST /users/task — option missing imageUrl: Zod rejects with 411', async () => {
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        signature: 'sig_broken',
        options: [{ imageUrl: 'https://example.com/1.jpg' }, {}],
      },
      { headers: { Authorization: `Bearer ${userToken}` } }
    );

    expect(res.status).toBe(411);
  });

  it('POST /users/task — no auth header: returns 401', async () => {
    const res = await http.post(`${API_URL}/users/task`, {
      signature: 'sig_noauth',
      options: [
        { imageUrl: 'https://example.com/1.jpg' },
        { imageUrl: 'https://example.com/2.jpg' },
      ],
    });

    expect(res.status).toBe(401);
  });

  it('POST /users/task — role isolation: worker token returns 403', async () => {
    const worker = await signupWorker();
    const res = await http.post(
      `${API_URL}/users/task`,
      {
        signature: 'sig_worker_token',
        options: [
          { imageUrl: 'https://example.com/1.jpg' },
          { imageUrl: 'https://example.com/2.jpg' },
        ],
      },
      { headers: { Authorization: `Bearer ${worker.token}` } }
    );

    expect(res.status).toBe(403);
  });

  // ─── 3b. LIST TASKS ─────────────────────────────────────────────────────────

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const validBody = () => ({
    title: 'List test task',
    signature: crypto.randomUUID(),
    options: [
      { imageUrl: 'https://example.com/thumb1.jpg' },
      { imageUrl: 'https://example.com/thumb2.jpg' },
    ],
  });
  const createTask = async (token: string, extra: Record<string, unknown> = {}): Promise<number> => {
    const res = await http.post(`${API_URL}/users/task`, { ...validBody(), ...extra }, { headers: auth(token) });
    expect(res.status).toBe(200);
    return res.data.id;
  };

  it('POST /users/task — custom budget and max votes set reward_per_vote', async () => {
    const id = await createTask(userToken, { totalBudgetSol: 0.5, maxSubmissions: 10 });
    const res = await http.get(`${API_URL}/users/task`, { params: { taskId: id }, headers: auth(userToken) });
    expect(res.data).toMatchObject({ amount: '500000000', maxSubmissions: 10 });
  });

  it('POST /users/task — fractional budgets are rounded, not truncated by float error', async () => {
    // 0.3 * 1e9 === 300000000.00000006 and 0.29 * 1e9 === 290000000 - epsilon-prone; exact lamports required
    for (const [sol, lamports] of [[0.1, '100000000'], [0.3, '300000000'], [0.29, '290000000'], [1.001, '1001000000']] as const) {
      const id = await createTask(userToken, { totalBudgetSol: sol, maxSubmissions: 1 });
      const res = await http.get(`${API_URL}/users/task`, { params: { taskId: id }, headers: auth(userToken) });
      expect(res.data.amount).toBe(lamports);
    }
  });

  it('POST /users/task — out-of-range vote limit or budget: 411', async () => {
    for (const extra of [{ maxSubmissions: 0 }, { maxSubmissions: 1001 }, { totalBudgetSol: 0.0009 }, { totalBudgetSol: 100.1 }]) {
      const res = await http.post(`${API_URL}/users/task`, { ...validBody(), ...extra }, { headers: auth(userToken) });
      expect(res.status).toBe(411);
    }
  });

  it('GET /users/tasks — returns only the caller\'s tasks, newest first', async () => {
    const other = await signupUser();
    const foreign = await createTask(other.token);
    const first = await createTask(userToken);
    const second = await createTask(userToken);
    const res = await http.get(`${API_URL}/users/tasks`, { headers: auth(userToken) });
    expect(res.status).toBe(200);
    const ids = res.data.tasks.map((t: { id: number }) => t.id);
    expect(ids.slice(0, 2)).toEqual([second, first]);
    expect(ids).not.toContain(foreign);
    const mine = await Promise.all(ids.map((id: number) =>
      http.get(`${API_URL}/users/task`, { params: { taskId: id }, headers: auth(userToken) })));
    expect(mine.every((r) => r.status === 200)).toBe(true);
    expect(res.data.tasks[0]).toEqual({ id: second, title: expect.any(String), status: 'ACTIVE', submissionCount: 0, maxSubmissions: 100, amount: '1000000000' });
  });

  it('GET /users/tasks — no auth header: returns 401', async () => {
    expect((await http.get(`${API_URL}/users/tasks`)).status).toBe(401);
  });

  it('GET /users/tasks — role isolation: worker token returns 403 Invalid or expired token', async () => {
    const worker = await signupWorker();
    const res = await http.get(`${API_URL}/users/tasks`, { headers: auth(worker.token) });
    expect(res.status).toBe(403);
    expect(res.data.message).toBe('Invalid or expired token.');
    expect(res.data).not.toHaveProperty('tasks');
  });

  // ─── 4. GET TASK ────────────────────────────────────────────────────────────

  it('GET /users/task — returns counts, status and totals; zero votes gives voteCount 0 for every option', async () => {
    const taskId = createdTaskId;
    const res = await http.get(`${API_URL}/users/task`, {
      params: { taskId },
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      taskId, title: expect.any(String), status: 'ACTIVE',
      submissionCount: 0, maxSubmissions: 100, amount: '1000000000', totalVotes: 0,
    });
    expect(res.data.options).toHaveLength(2);
    for (const option of res.data.options) {
      expect(option).toEqual({ id: expect.any(Number), image_url: expect.any(String), task_id: taskId, voteCount: 0 });
      expect(option).not.toHaveProperty('submissions');
    }
  });

  it('GET /users/task — ownership check: different user returns 403 Unauthorized', async () => {
    const otherUser = await signupUser();
    const res = await http.get(`${API_URL}/users/task`, {
      params: { taskId: createdTaskId },
      headers: { Authorization: `Bearer ${otherUser.token}` },
    });

    expect(res.status).toBe(403);
    expect(res.data.message).toBe('Unauthorized');
  });

  it('GET /users/task — non-existent taskId: returns 404 Task not found', async () => {
    const res = await http.get(`${API_URL}/users/task`, {
      params: { taskId: 999999999 },
      headers: { Authorization: `Bearer ${userToken}` },
    });

    expect(res.status).toBe(404);
    expect(res.data.message).toBe('Task not found');
  });

  it('GET /users/task — taskId=0: returns 404 (valid number, no matching record)', async () => {
    const res = await http.get(`${API_URL}/users/task`, {
      params: { taskId: 0 },
      headers: { Authorization: `Bearer ${userToken}` },
    });

    expect(res.status).toBe(404);
    expect(res.data.message).toBe('Task not found');
  });

  it('GET /users/task — non-numeric taskId (taskId=abc): Zod rejects with 411', async () => {
    const res = await http.get(`${API_URL}/users/task`, {
      params: { taskId: 'abc' },
      headers: { Authorization: `Bearer ${userToken}` },
    });

    expect(res.status).toBe(411);
    expect(res.data.message).toBe('invalid input');
  });

  it('GET /users/task — missing taskId query param: Zod rejects with 411', async () => {
    const res = await http.get(`${API_URL}/users/task`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });

    expect(res.status).toBe(411);
  });

  it('GET /users/task — no auth header: returns 401', async () => {
    const res = await http.get(`${API_URL}/users/task`, {
      params: { taskId: createdTaskId },
    });

    expect(res.status).toBe(401);
  });
});
