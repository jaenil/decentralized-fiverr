import { describe, it, expect } from "vitest";
import { signupUser, signupWorker } from "./helpers/auth";
import { holdRowLock, waitForBlockedQueries, workerIdByAddress } from "./helpers/locks";
import { balance, history, payout, workerWithOneVote } from "./helpers/payouts";
import { API_URL, headers, http, task } from "./helpers/tasks";

// Each test holds a row lock from its own connection, fires requests, waits until every one of them
// is provably blocked on that lock (pg_stat_activity), then releases: no reliance on scheduling luck.
describe.skipIf(process.env.DF_ISOLATED_TEST !== "1")("Vote row locks", () => {
  it("two votes by one worker on DIFFERENT tasks are both credited", async () => {
    const user = await signupUser();
    const worker = await signupWorker();
    const inputs = [await task(user.token), await task(user.token)];
    const lock = await holdRowLock("Worker", await workerIdByAddress(worker.walletId));
    const pending = inputs.map((input) =>
      http.post(`${API_URL}/workers/submission`, input, { headers: headers(worker.token) }));
    try {
      await waitForBlockedQueries(2);
    } finally {
      await lock.release();
    }
    expect((await Promise.all(pending)).map((r) => r.status)).toEqual([200, 200]);
    const balance = await http.get(`${API_URL}/workers/balance`, { headers: headers(worker.token) });
    expect(balance.data.pendingAmount).toBe("20000000");
  });

  it("when one slot remains, exactly one of two workers is accepted and paid", async () => {
    const user = await signupUser();
    const [w1, w2] = [await signupWorker(), await signupWorker()];
    const input = await task(user.token, undefined, { maxSubmissions: 1, totalBudgetSol: 0.01 });
    const lock = await holdRowLock("Task", input.taskId);
    const pending = [w1, w2].map((w) =>
      http.post(`${API_URL}/workers/submission`, { taskId: input.taskId, optionId: input.optionId }, { headers: headers(w.token) }));
    try {
      await waitForBlockedQueries(2);
    } finally {
      await lock.release();
    }
    const results = await Promise.all(pending);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(results.find((r) => r.status === 400)!.data).toEqual({ message: "Task already completed" });
    const detail = await http.get(`${API_URL}/users/task`, { params: { taskId: input.taskId }, headers: headers(user.token) });
    expect(detail.data).toMatchObject({ status: "COMPLETED", submissionCount: 1, totalVotes: 1 });
    const balances = await Promise.all([w1, w2].map((w) => http.get(`${API_URL}/workers/balance`, { headers: headers(w.token) })));
    expect(balances.map((b) => b.data.pendingAmount).sort()).toEqual(["0", "10000000"]);
  });

  it("locks Task before Worker: a vote waiting on its task holds no worker lock", async () => {
    // If the route took the Worker lock first, the vote blocked on task A would hold this worker's row,
    // and the same worker's vote on task B could not finish until task A was released.
    const user = await signupUser();
    const worker = await signupWorker();
    const [a, b] = [await task(user.token), await task(user.token)];
    const lock = await holdRowLock("Task", a.taskId);
    let waiting: ReturnType<typeof http.post> | undefined;
    try {
      waiting = http.post(`${API_URL}/workers/submission`, a, { headers: headers(worker.token) });
      await waitForBlockedQueries(1);
      const other = await http.post(`${API_URL}/workers/submission`, b, {
        headers: headers(worker.token),
        timeout: 3000,
      });
      expect(other.status).toBe(200);
    } finally {
      await lock.release();
    }
    expect((await waiting!).status).toBe(200);
    const balance = await http.get(`${API_URL}/workers/balance`, { headers: headers(worker.token) });
    expect(balance.data.pendingAmount).toBe("20000000");
  });

  it("pays the balance once when two withdrawals race", async () => {
    const { worker } = await workerWithOneVote();
    const lock = await holdRowLock("Worker", await workerIdByAddress(worker.walletId));
    const requests = [payout(worker.token), payout(worker.token)];
    try {
      await waitForBlockedQueries(2);
    } finally {
      await lock.release();
    }
    const results = await Promise.all(requests);
    expect(results.filter((r) => r.status === 200 && r.data.status === "DONE")).toHaveLength(1);
    expect([400, 409]).toContain(results.find((r) => r.data.status !== "DONE")!.status);
    expect(await balance(worker.token)).toEqual({ pendingAmount: "0", lockedAmount: "0", paidAmount: "10000000" });
    expect(await history(worker.token)).toHaveLength(1);
  });

  it("preserves all earnings when a vote races a payout", async () => {
    const { worker, user } = await workerWithOneVote();
    const second = await task(user.token);
    const lock = await holdRowLock("Worker", await workerIdByAddress(worker.walletId));
    const vote = http.post(`${API_URL}/workers/submission`, second, { headers: headers(worker.token) });
    const withdrawal = payout(worker.token);
    try {
      await waitForBlockedQueries(2);
    } finally {
      await lock.release();
    }
    expect((await vote).status).toBe(200);
    expect((await withdrawal).data.status).toBe("DONE");
    const b = await balance(worker.token);
    expect(BigInt(b.pendingAmount) + BigInt(b.lockedAmount) + BigInt(b.paidAmount)).toBe(20000000n);
    expect(b.lockedAmount).toBe("0");
  });
});
