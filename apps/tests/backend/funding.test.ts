import { Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertDevnetUrl } from "../../backend/scripts/devnet-funding-check";
import { assertLedgerMode } from "../../backend/src/services/ledger";
import {
  SimulatedFundingVerifier,
  SolanaFundingVerifier,
} from "../../backend/src/solana/funding";
import { Client } from "pg";
import { startApp } from "./helpers/app";
import { signupUser } from "./helpers/auth";
import { API_URL, headers, http } from "./helpers/tasks";

const TREASURY = "treasury";
const PAYER = "customer";
const rpc = "http://127.0.0.1:1";
const verifier = new SolanaFundingVerifier(rpc, TREASURY);
const input = { signature: "sig", payerAddress: PAYER, expectedLamports: 100n };
const transfer = (source = PAYER, destination = TREASURY, lamports = 100) => ({
  program: "system",
  programId: SystemProgram.programId,
  parsed: { type: "transfer", info: { source, destination, lamports } },
});
const parsedTx = (
  instructions = [transfer()],
  meta: unknown = { err: null },
) => ({ meta, transaction: { message: { instructions } } });
const getTx = () => vi.spyOn(Connection.prototype, "getParsedTransaction");
afterEach(() => vi.restoreAllMocks());

it("simulates only non-empty signatures at the requested budget", async () => {
  const simulated = new SimulatedFundingVerifier();
  expect(await simulated.verify(input)).toEqual({ ok: true, lamports: 100n });
  expect((await simulated.verify({ ...input, signature: "" })).ok).toBe(false);
});

it.each([
  [null, "Transaction not found"],
  [parsedTx([], { err: {} }), "Transaction failed on chain"],
  [
    parsedTx([transfer("other")]),
    "No transfer to the treasury from this address",
  ],
  [
    parsedTx([transfer(PAYER, "other")]),
    "No transfer to the treasury from this address",
  ],
  [
    parsedTx([transfer(PAYER, TREASURY, 99)]),
    "Transfer amount below task budget",
  ],
] as const)("rejects an unverified receipt %#", async (tx, reason) => {
  getTx().mockResolvedValue(tx as never);
  expect(await verifier.verify(input)).toEqual({ ok: false, reason });
});

it.each([
  parsedTx([transfer()], null),
  parsedTx([transfer()], {}),
  parsedTx([transfer(PAYER, TREASURY, 2 ** 53)]),
])("fails closed for incomplete status or inexact lamports %#", async (tx) => {
  getTx().mockResolvedValue(tx as never);
  expect((await verifier.verify(input)).ok).toBe(false);
});

it.each([100, 150])(
  "accepts a confirmed transfer of %i lamports",
  async (lamports) => {
    const rpcCall = getTx().mockResolvedValue(
      parsedTx([transfer(PAYER, TREASURY, lamports)]) as never,
    );
    expect(await verifier.verify(input)).toEqual({
      ok: true,
      lamports: BigInt(lamports),
    });
    expect(rpcCall).toHaveBeenCalledWith("sig", {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
  },
);

it.each([
  [transfer(PAYER, TREASURY, 125), { ok: true, lamports: 125n }],
  [transfer("other"), { ok: false, reason: "No transfer to the treasury from this address" }],
  [transfer(PAYER, "other"), { ok: false, reason: "No transfer to the treasury from this address" }],
  [transfer(PAYER, TREASURY, 99), { ok: false, reason: "Transfer amount below task budget" }],
] as const)("checks a system transfer invoked by a wallet program %#", async (inner, expected) => {
  const walletProgram = new PublicKey(new Uint8Array(32).fill(1));
  const envelope = {
    meta: { err: null, innerInstructions: [{ index: 0, instructions: [{ ...inner, stackHeight: 2 }] }] },
    transaction: { message: { instructions: [{ programId: walletProgram, accounts: [], data: "2", stackHeight: 1 }] } },
  };
  getTx().mockResolvedValue(envelope as never);
  expect(await verifier.verify(input)).toEqual(expected);
});

it("returns a safe reason on RPC failure", async () => {
  getTx().mockRejectedValue(new Error("private RPC URL"));
  expect(await verifier.verify(input)).toEqual({
    ok: false,
    reason: "Could not reach Solana RPC",
  });
});

it("refuses a non-devnet funding check", () => {
  expect(() => assertDevnetUrl("https://api.mainnet-beta.solana.com")).toThrow(
    "devnet",
  );
});

describe.skipIf(process.env.DF_ISOLATED_TEST !== "1")(
  "verified task creation",
  () => {
    it.for([true, false])(
      "recovers the unique insert race (same owner = %s)",
      async (sameOwner, ctx) => {
        // Hold the first verifier until both requests have observed that the receipt is unclaimed.
        let release!: () => void;
        const bothVerifying = new Promise<void>((resolve) => {
          release = resolve;
        });
        let verified = 0;
        const app = await startApp({
          fundingVerifier: {
            async verify({ expectedLamports }) {
              if (++verified === 2) release();
              await bothVerifying;
              return { ok: true, lamports: expectedLamports };
            },
          },
        });
        ctx.onTestFinished(app.close);
        const a = await signupUser();
        const b = sameOwner ? a : await signupUser();
        const body = {
          signature: crypto.randomUUID(),
          options: [{ imageUrl: "a" }, { imageUrl: "b" }],
        };
        const results = await Promise.all(
          [a, b].map((user) =>
            http.post(`${app.apiUrl}/users/task`, body, {
              headers: headers(user.token),
            }),
          ),
        );
        expect(results.map((r) => r.status).sort()).toEqual(
          sameOwner ? [200, 200] : [200, 409],
        );
        if (sameOwner) {
          expect(results.map((r) => r.data.alreadyCreated).sort()).toEqual([
            false,
            true,
          ]);
          expect(results[0].data.id).toBe(results[1].data.id);
        } else {
          expect(results.find((r) => r.status === 409)?.data.message).toBe(
            "Payment signature already used",
          );
        }
      },
    );

    it("allows a verified receipt to be retried after option persistence rolls back", async () => {
      const user = await signupUser();
      const body = {
        signature: crypto.randomUUID(),
        options: [{ imageUrl: "retry-option-test" }, { imageUrl: "b" }],
      };
      const create = () =>
        http.post(`${API_URL}/users/task`, body, {
          headers: headers(user.token),
        });
      const pg = new Client({ connectionString: process.env.DATABASE_URL });
      await pg.connect();
      try {
        await pg.query(`CREATE FUNCTION reject_test_option() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected option failure'; END $$`);
        await pg.query(`CREATE TRIGGER reject_test_option BEFORE INSERT ON "Option" FOR EACH ROW
        WHEN (NEW.image_url = 'retry-option-test') EXECUTE FUNCTION reject_test_option()`);
        expect((await create()).status).toBe(500);
        const list = await http.get(`${API_URL}/users/tasks`, {
          headers: headers(user.token),
        });
        expect(list.data.tasks).toHaveLength(0);
      } finally {
        await pg.query('DROP TRIGGER IF EXISTS reject_test_option ON "Option"');
        await pg.query("DROP FUNCTION IF EXISTS reject_test_option()");
        await pg.end();
      }
      const retry = await create();
      expect(retry.status).toBe(200);
      expect(retry.data).toEqual({
        id: expect.any(Number),
        alreadyCreated: false,
      });
      expect((await create()).data).toEqual({
        id: retry.data.id,
        alreadyCreated: true,
      });
    });

    it("checks the authenticated payer, records the requested budget, and protects receipt ownership", async (ctx) => {
      const { db } = await import("../../backend/src/prisma/db");
      const app = await startApp({
        payer: {
          mode: "solana",
          address: TREASURY,
          prepare: vi.fn(),
          submit: vi.fn(),
          check: vi.fn(),
        },
        fundingVerifier: verifier,
      });
      ctx.onTestFinished(app.close);
      expect((await http.get(`${app.apiUrl}/config`)).data).toEqual({
        paymentsMode: "solana",
        treasuryAddress: TREASURY,
      });
      const [a, b] = await Promise.all([signupUser(), signupUser()]);
      const body = {
        signature: crypto.randomUUID(),
        totalBudgetSol: 1,
        options: [{ imageUrl: "a" }, { imageUrl: "b" }],
      };
      const create = (token: string) =>
        http.post(`${app.apiUrl}/users/task`, body, {
          headers: headers(token),
        });
      const rpcCall = getTx().mockResolvedValue(
        parsedTx([transfer(a.walletId, TREASURY, 10)]) as never,
      );
      const low = await create(a.token);
      expect(low.status).toBe(402);
      expect(low.data.message).toBe("Transfer amount below task budget");
      rpcCall.mockResolvedValue(
        parsedTx([transfer(a.walletId, TREASURY, 2_000_000_000)]) as never,
      );
      expect((await create(b.token)).status).toBe(402);
      const first = await create(a.token);
      expect(first.status).toBe(200);
      expect(first.data).toEqual({
        id: expect.any(Number),
        alreadyCreated: false,
      });
      const detail = await http.get(`${app.apiUrl}/users/task`, {
        params: { taskId: first.data.id },
        headers: headers(a.token),
      });
      expect(detail.data.amount).toBe("1000000000");
      expect(
        await db.orm.public.Task.where({ id: first.data.id }).first(),
      ).toMatchObject({ funding_mode: "SOLANA" });
      rpcCall.mockRejectedValue(new Error("RPC unavailable on retry"));
      expect((await create(a.token)).data).toEqual({
        id: first.data.id,
        alreadyCreated: true,
      });
      const conflict = await create(b.token);
      expect(conflict.status).toBe(409);
      expect(conflict.data.message).toBe("Payment signature already used");
      expect(rpcCall).toHaveBeenCalledTimes(3);
      await expect(assertLedgerMode(db, "simulated")).rejects.toThrow(
        "Use a separate database for PAYMENTS_MODE=simulated",
      );
    });

    it("refuses solana startup after a simulated task", async () => {
      const { db } = await import("../../backend/src/prisma/db");
      const { task } = await import("./helpers/tasks");
      await task((await signupUser()).token);
      await expect(assertLedgerMode(db, "solana")).rejects.toThrow(
        "Use a separate database for PAYMENTS_MODE=solana",
      );
    });
  },
);
