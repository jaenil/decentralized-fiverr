import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { SimulatedPayer, type Payer } from "../../backend/src/solana/payer";
import { SolanaFundingVerifier } from "../../backend/src/solana/funding";
import { startApp } from "./helpers/app";
import { signupWorker } from "./helpers/auth";
import { balance, history, payout, workerWithOneVote } from "./helpers/payouts";
import { API_URL, headers, http, task } from "./helpers/tasks";

const paid = { pendingAmount: "0", lockedAmount: "0", paidAmount: "10000000" };
const locked = { pendingAmount: "0", lockedAmount: "10000000", paidAmount: "0" };
const pending = { pendingAmount: "10000000", lockedAmount: "0", paidAmount: "0" };

describe("Payout lifecycle", () => {
  it("pays a confirmed transfer and records its signature", async () => {
    const { worker } = await workerWithOneVote();
    const res = await payout(worker.token);
    expect(res.status).toBe(200);
    expect(res.data).toEqual({
      id: expect.any(Number),
      status: "DONE",
      amount: "10000000",
      signature: expect.stringMatching(/^simulated-confirm-/),
      failureReason: null,
    });
    expect(await balance(worker.token)).toEqual(paid);
  });

  it("restores a definite failure and records the retry newest first for its worker only", async () => {
    const { worker } = await workerWithOneVote();
    const first = await payout(worker.token, "fail");
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ status: "FAILED", failureReason: "simulated transfer failure" });
    expect(await balance(worker.token)).toEqual(pending);
    const retry = await payout(worker.token);
    expect(retry.data.status).toBe("DONE");
    expect(await history(worker.token)).toEqual([retry.data, first.data]);
    expect(await history((await signupWorker()).token)).toEqual([]);
    expect(await balance(worker.token)).toEqual(paid);
  });

  it.each([
    ["unknown-landed", "DONE", null, paid],
    ["unknown-lost", "FAILED", "simulated blockhash expired", pending],
  ] as const)(
    "keeps %s locked until a later POST checks the same transfer",
    async (simulate, status, failureReason, finalBalance) => {
      const { worker } = await workerWithOneVote();
      const first = await payout(worker.token, simulate);
      expect(first.status).toBe(202);
      expect(first.data.status).toBe("PROCESSING");
      expect(await history(worker.token)).toEqual([first.data]);
      expect(await balance(worker.token)).toEqual(locked);
      const second = await payout(worker.token);
      expect(second.status).toBe(200);
      expect(second.data).toEqual({ ...first.data, status, failureReason });
      expect(await history(worker.token)).toEqual([second.data]);
      expect(await balance(worker.token)).toEqual(finalBalance);
    },
  );

  it("rejects a zero balance", async () => {
    const worker = await signupWorker();
    const res = await payout(worker.token);
    expect(res.status).toBe(400);
    expect(res.data).toEqual({ message: "Nothing to pay out" });
  });
});

describe.skipIf(process.env.DF_ISOLATED_TEST !== "1")("Driver and recovery boundaries", () => {
  const simulated = new SimulatedPayer();
  const base: Payer = {
    mode: "simulated",
    address: simulated.address,
    prepare: simulated.prepare.bind(simulated),
    submit: simulated.submit.bind(simulated),
    check: simulated.check.bind(simulated),
  };

  it.for(["private text", "Worker not found"])(
    "returns 500 and leaves no reservation for prepare error %s",
    async (message, ctx) => {
      const { worker } = await workerWithOneVote();
      const app = await startApp({
        payer: {
          ...base,
          prepare: async () => {
            throw new Error(message);
          },
        },
      });
      ctx.onTestFinished(app.close);
      const res = await payout(worker.token, undefined, app.apiUrl);
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.data)).not.toContain(message);
      expect(await history(worker.token)).toEqual([]);
      expect(await balance(worker.token)).toEqual(pending);
    },
  );

  it("treats unexpected submit and check exceptions as unknown and recovers without rebroadcast", async (ctx) => {
    const { worker } = await workerWithOneVote();
    let broadcasts = 0;
    let recordedAtSend: unknown;
    const app = await startApp({
      payer: {
        ...base,
        submit: async () => {
          broadcasts++;
          recordedAtSend = (await history(worker.token))[0];
          throw new Error("connection lost after send");
        },
        check: async () => {
          throw new Error("unavailable");
        },
      },
    });
    ctx.onTestFinished(app.close);
    const first = await payout(worker.token, undefined, app.apiUrl);
    expect(first.status).toBe(202);
    const second = await payout(worker.token, undefined, app.apiUrl);
    expect(second.status).toBe(409);
    expect(second.data).toEqual({ message: "A payout is already in progress" });
    expect(await balance(worker.token)).toEqual(locked);
    expect((await payout(worker.token)).data).toEqual({ ...first.data, status: "DONE" });
    expect(broadcasts).toBe(1);
    expect(recordedAtSend).toEqual(first.data);
  });

  it("keeps funds reserved if a driver returns an unrecognised outcome", async (ctx) => {
    const { worker } = await workerWithOneVote();
    const app = await startApp({
      payer: { ...base, submit: async () => JSON.parse('{"status":"unavailable"}') },
    });
    ctx.onTestFinished(app.close);
    const res = await payout(worker.token, undefined, app.apiUrl);
    expect(res.status).toBe(202);
    expect(res.data.status).toBe("PROCESSING");
    expect(await balance(worker.token)).toEqual(locked);
    expect((await payout(worker.token)).data.status).toBe("DONE");
  });

  it("ignores simulation headers for Solana, isolates modes and filters private failure details", async (ctx) => {
    const { worker } = await workerWithOneVote();
    let requestedSimulation: unknown = "unset";
    const app = await startApp({
      fundingVerifier: new SolanaFundingVerifier("http://127.0.0.1:1", base.address),
      payer: {
        ...base,
        mode: "solana",
        prepare: async (input) => {
          requestedSimulation = input.simulate;
          return base.prepare(input);
        },
        submit: async () => ({ status: "unknown", reason: "timeout" }),
        check: async () => ({ status: "failed", reason: "private node URL with credentials" }),
      },
    });
    ctx.onTestFinished(app.close);
    const first = await payout(worker.token, "fail", app.apiUrl);
    expect(first.status).toBe(202);
    expect(requestedSimulation).toBeUndefined();
    // The simulated payer would confirm this signature if given it.
    expect((await payout(worker.token)).status).toBe(409);
    expect(await balance(worker.token)).toEqual(locked);
    const second = await payout(worker.token, undefined, app.apiUrl);
    expect(second.data.status).toBe("FAILED");
    expect(second.data.failureReason).toBeTruthy();
    expect(JSON.stringify(await history(worker.token))).not.toContain("private node URL");
    expect(await balance(worker.token)).toEqual(pending);
  });

  it("does not count the same signed transaction toward a second earned balance", async (ctx) => {
    const { user, worker } = await workerWithOneVote();
    const prepared = await base.prepare({ to: worker.walletId, lamports: 10000000n });
    let sends = 0;
    const app = await startApp({
      payer: {
        ...base,
        prepare: async () => prepared,
        submit: async () => {
          sends++;
          return { status: "confirmed" };
        },
      },
    });
    ctx.onTestFinished(app.close);
    expect((await payout(worker.token, undefined, app.apiUrl)).data.status).toBe("DONE");
    const input = await task(user.token);
    expect(
      (await http.post(`${API_URL}/workers/submission`, input, { headers: headers(worker.token) })).status,
    ).toBe(200);
    expect((await payout(worker.token, undefined, app.apiUrl)).status).toBe(409);
    expect(await balance(worker.token)).toEqual({ ...paid, pendingAmount: "10000000" });
    expect(await history(worker.token)).toHaveLength(1);
    expect(sends).toBe(1);
  });

  it("abandons a stale prepare after another withdrawal, even when the pending balance matches again", async (ctx) => {
    const { user, worker } = await workerWithOneVote();
    let intervening: number | undefined;
    let sends = 0;
    const app = await startApp({
      payer: {
        ...base,
        prepare: async (input) => {
          intervening = (await payout(worker.token)).status;
          const vote = await task(user.token);
          await http.post(`${API_URL}/workers/submission`, vote, { headers: headers(worker.token) });
          return base.prepare(input);
        },
        submit: async () => {
          sends++;
          return { status: "confirmed" };
        },
      },
    });
    ctx.onTestFinished(app.close);
    expect((await payout(worker.token, undefined, app.apiUrl)).status).toBe(409);
    expect(intervening).toBe(200);
    expect(sends).toBe(0);
    expect(await history(worker.token)).toHaveLength(1);
    expect(await balance(worker.token)).toEqual({ ...paid, pendingAmount: "10000000" });
  });

  it("retries changed balances at most three times before returning a conflict", async (ctx) => {
    const { user, worker } = await workerWithOneVote();
    let prepares = 0;
    const app = await startApp({
      payer: {
        ...base,
        prepare: async (input) => {
          prepares++;
          const vote = await task(user.token);
          await http.post(`${API_URL}/workers/submission`, vote, { headers: headers(worker.token) });
          return base.prepare(input);
        },
      },
    });
    ctx.onTestFinished(app.close);
    const res = await payout(worker.token, undefined, app.apiUrl);
    expect(res.status).toBe(409);
    expect(res.data).toEqual({ message: "Balance changed, try again" });
    expect(prepares).toBe(3);
    expect(await history(worker.token)).toEqual([]);
    expect(await balance(worker.token)).toEqual({ ...pending, pendingAmount: "40000000" });
  });

  it("the operator command settles stranded rows and can be run repeatedly", async () => {
    const a = (await workerWithOneVote()).worker;
    const b = (await workerWithOneVote()).worker;
    const first = await payout(a.token, "unknown-landed");
    const second = await payout(b.token, "unknown-lost");
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    const run = () => promisify(execFile)("npm", ["run", "--silent", "payouts:reconcile", "-w", "backend"]);
    const { stdout } = await run();
    expect(stdout.split("\n")).toContain(
      `Payout ${first.data.id} DONE 10000000 lamports ${first.data.signature}`,
    );
    expect(stdout.split("\n")).toContain(
      `Payout ${second.data.id} FAILED 10000000 lamports ${second.data.signature}`,
    );
    expect(await balance(a.token)).toEqual(paid);
    expect(await balance(b.token)).toEqual(pending);
    expect((await run()).stdout.trim()).toBe("");
  });
});
