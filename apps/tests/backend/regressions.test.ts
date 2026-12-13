import { describe, it, expect } from "vitest";
import { signedSignup, signupUser, signupWorker } from "./helpers/auth";
import { API_URL, headers, http, task } from "./helpers/tasks";

describe("Signed customer authentication", () => {
  it.each(["address", "nonce", "signature"] as const)(
    "rejects missing %s",
    async (field) => {
      const payload: Record<string, string> = await signedSignup();
      delete payload[field];
      const result = await http.post(`${API_URL}/users/signup`, payload);
      expect(result.status).toBe(400);
      expect(result.data.token).toBeUndefined();
    },
  );

  it("rejects a valid signature if the signed nonce is changed", async () => {
    const payload = await signedSignup();
    const result = await http.post(`${API_URL}/users/signup`, {
      ...payload,
      nonce: payload.nonce + " altered",
    });
    expect(result.status).toBe(401);
    expect(result.data.token).toBeUndefined();
  });

  it("rejects a signature from another wallet", async () => {
    const payload = await signedSignup();
    const other = await signedSignup();
    const result = await http.post(`${API_URL}/users/signup`, {
      ...payload,
      address: other.address,
    });
    expect(result.status).toBe(401);
    expect(result.data.token).toBeUndefined();
  });

  it.each([{ address: "not-a-public-key" }, { signature: "not-base58-0" }])(
    "rejects malformed signing data %j",
    async (override) => {
      const result = await http.post(`${API_URL}/users/signup`, {
        ...(await signedSignup()),
        ...override,
      });
      expect(result.status).toBe(401);
      expect(result.data.token).toBeUndefined();
    },
  );
});

describe("Database regression coverage", () => {
  it("concurrent duplicate votes create one submission and credit only one reward", async () => {
    const user = await signupUser();
    const worker = await signupWorker();
    const input = await task(user.token);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        http.post(`${API_URL}/workers/submission`, input, {
          headers: headers(worker.token),
        }),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([
      200, 409, 409, 409,
    ]);
    for (const result of results.filter((r) => r.status === 409))
      expect(result.data).toEqual({ message: "Already voted on this task" });
    const balance = await http.get(`${API_URL}/workers/balance`, {
      headers: headers(worker.token),
    });
    expect(balance.status).toBe(200);
    expect(balance.data).toEqual({
      pendingAmount: "10000000",
      lockedAmount: "0",
      paidAmount: "0",
    });
    const detail = await http.get(`${API_URL}/users/task`, {
      params: { taskId: input.taskId },
      headers: headers(user.token),
    });
    expect(detail.status).toBe(200);
    expect(detail.data.totalVotes).toBe(1);
  });
});

// Characterizations, NOT evidence that these safeguards are implemented.
// Replace these assertions with rejection/completion assertions when backend work lands.
describe("Known unfinished behavior — current contract", () => {
  it("currently accepts replay of the same signed login payload", async () => {
    const payload = await signedSignup();
    const first = await http.post(`${API_URL}/users/signup`, payload);
    expect(first.status).toBe(200);
    const replay = await http.post(`${API_URL}/users/signup`, payload);
    expect(replay.status).toBe(200);
    expect(replay.data.token).toEqual(expect.any(String));
  });

  it.todo(
    "Reject expired, consumed, or never-issued login challenges once nonce storage exists",
  );
});

describe("Funding receipts", () => {
  const body = () => ({
    signature: crypto.randomUUID(),
    options: [{ imageUrl: "a" }, { imageUrl: "b" }],
  });
  const create = (token: string, payment: ReturnType<typeof body>) =>
    http.post(`${API_URL}/users/task`, payment, { headers: headers(token) });

  it("returns the existing task when a customer retries after a lost response", async () => {
    const user = await signupUser();
    const payment = body();
    const first = await create(user.token, payment);
    expect(first.data).toEqual({ id: expect.any(Number), alreadyCreated: false });
    const retry = await create(user.token, payment);
    expect(retry.status).toBe(200);
    expect(retry.data).toEqual({ id: first.data.id, alreadyCreated: true });
  });

  it.each([true, false])("looks up a claimed signature before validating the draft (owner = %s)", async (sameOwner) => {
    const owner = await signupUser();
    const requester = sameOwner ? owner : await signupUser();
    const payment = body();
    const first = await create(owner.token, payment);
    expect(first.status).toBe(200);
    const options = { headers: headers(requester.token) };
    const url = `${API_URL}/users/task`;
    const result = await http.post(url, { signature: payment.signature }, options);
    expect(result.status).toBe(sameOwner ? 200 : 409);
    expect(result.data).toEqual(sameOwner
      ? { id: first.data.id, alreadyCreated: true }
      : { message: "Payment signature already used" });
    expect((await http.post(url, { signature: crypto.randomUUID() }, options)).status).toBe(411);
  });

  it("two simultaneous creations using one payment produce one task", async () => {
    const user = await signupUser();
    const payment = body();
    const results = await Promise.all([create(user.token, payment), create(user.token, payment)]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(results[0].data.id).toBe(results[1].data.id);
    expect(results.map(r => r.data.alreadyCreated).sort()).toEqual([false, true]);
    const list = await http.get(`${API_URL}/users/tasks`, { headers: headers(user.token) });
    expect(list.data.tasks).toHaveLength(1);
  });

  it("refuses another customer racing to claim the same payment", async () => {
    const [a, b] = await Promise.all([signupUser(), signupUser()]);
    const payment = body();
    const results = await Promise.all([create(a.token, payment), create(b.token, payment)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(results.find(r => r.status === 409)?.data).toEqual({ message: "Payment signature already used" });
  });

  it("reports the simulated mode without authentication", async () => {
    expect((await http.get(`${API_URL}/config`)).data).toEqual({ paymentsMode: "simulated", treasuryAddress: null });
  });
});
