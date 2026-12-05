import { describe, expect, it } from "vitest";
import { Client } from "pg";
import { balance, history, payout, workerWithOneVote } from "./helpers/payouts";

// Faults affect real transactions on the disposable database only.
describe.skipIf(process.env.DF_ISOLATED_TEST !== "1")("Payout database failure recovery", () => {
  it.each(["INSERT", "UPDATE"] as const)("recovers after a failed payout %s", async (operation) => {
    const { worker } = await workerWithOneVote();
    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    try {
      await pg.query(`CREATE FUNCTION test_reject_payout() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected payout persistence failure'; END $$`);
      const condition = operation === "UPDATE" ? "WHEN (NEW.status::text = 'DONE')" : "";
      await pg.query(`CREATE TRIGGER test_reject_payout BEFORE ${operation} ON "Payouts"
        FOR EACH ROW ${condition} EXECUTE FUNCTION test_reject_payout()`);
      const first = await payout(worker.token);
      if (operation === "INSERT") {
        expect(first.status).toBe(500);
        expect(await balance(worker.token)).toEqual({
          pendingAmount: "10000000",
          lockedAmount: "0",
          paidAmount: "0",
        });
        expect(await history(worker.token)).toEqual([]);
      } else {
        expect(first.status).toBe(202);
        expect(first.data).toMatchObject({
          status: "PROCESSING",
          signature: expect.stringMatching(/^simulated-confirm-/),
        });
        expect(await balance(worker.token)).toEqual({
          pendingAmount: "0",
          lockedAmount: "10000000",
          paidAmount: "0",
        });
        expect(await history(worker.token)).toEqual([first.data]);
      }
      await pg.query('DROP TRIGGER test_reject_payout ON "Payouts"');
      const retry = await payout(worker.token);
      expect(retry.status).toBe(200);
      expect(retry.data.status).toBe("DONE");
      if (operation === "UPDATE")
        expect(retry.data).toMatchObject({ id: first.data.id, signature: first.data.signature });
      expect(await history(worker.token)).toEqual([retry.data]);
      expect(await balance(worker.token)).toEqual({
        pendingAmount: "0",
        lockedAmount: "0",
        paidAmount: "10000000",
      });
    } finally {
      await pg.query('DROP TRIGGER IF EXISTS test_reject_payout ON "Payouts"');
      await pg.query("DROP FUNCTION IF EXISTS test_reject_payout()");
      await pg.end();
    }
  });
});
