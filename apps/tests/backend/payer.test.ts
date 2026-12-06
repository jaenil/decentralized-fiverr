import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import {
  Connection,
  Keypair,
  SendTransactionError,
  SystemInstruction,
  Transaction,
} from "@solana/web3.js";
import {
  SimulatedPayer,
  SolanaPayer,
  createPayerFromEnv,
  EXPIRY_MARGIN_BLOCKS,
  type PreparedTransfer,
} from "../../backend/src/solana/payer";

// Unit tests: no HTTP, no network. Every Connection method the payer uses is stubbed with
// vi.spyOn(Connection.prototype, …), and the default stub rejects so an unstubbed call fails loudly.
// Exception: in @solana/web3.js 1.99 getBlockHeight is an own property assigned in the Connection
// constructor (lib/index.esm.js: `this.getBlockHeight = (() => {…})()`), not a prototype method, so it
// is stubbed on the payer's Connection instance instead (stubBlockHeight). The RPC URL is a closed
// loopback port, so even a missed stub could not leave the machine.
const RPC_URL = "http://127.0.0.1:9";
// Fixed-seed fixtures: never funded, never used outside this file.
const treasury = Keypair.fromSeed(new Uint8Array(32).fill(7));
const TREASURY_SECRET = bs58.encode(treasury.secretKey);
const recipient = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58();
const BLOCKHASH = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey.toBase58();

const STUBBED = [
  "getLatestBlockhash",
  "getBalance",
  "sendRawTransaction",
  "sendTransaction",
  "sendEncodedTransaction",
  "getSignatureStatuses",
  "confirmTransaction",
  "getEpochInfo",
  "getSlot",
] as const;

function stubConnection() {
  const spies = Object.fromEntries(
    STUBBED.map((name) => [
      name,
      vi
        .spyOn(Connection.prototype, name as any)
        .mockImplementation(async () => {
          throw new Error(`unexpected network call: ${name}`);
        }),
    ]),
  ) as Record<(typeof STUBBED)[number], ReturnType<typeof vi.spyOn>>;
  return spies;
}

/** getBlockHeight lives on the instance, not the prototype: stub it on the payer's own Connection. */
function stubBlockHeight(payer: SolanaPayer) {
  const connection = (payer as unknown as { connection: Connection }).connection;
  expect(connection).toBeInstanceOf(Connection);
  return vi.spyOn(connection, "getBlockHeight").mockImplementation(async () => {
    throw new Error("unexpected network call: getBlockHeight");
  });
}

const status = (s: object | null) => ({ context: { slot: 1000 }, value: [s] });
const epochInfo = (blockHeight: number, absoluteSlot = blockHeight) => ({
  epoch: 0, slotsInEpoch: 432000, slotIndex: absoluteSlot, absoluteSlot, blockHeight,
});
const confirmedStatus = { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" };

async function caught(fn: () => unknown): Promise<Error> {
  try {
    await fn();
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a throw");
}

describe("SimulatedPayer", () => {
  it.each([
    ["confirm", "confirmed", "confirmed"],
    ["fail", "failed", "failed"],
    ["unknown-landed", "unknown", "confirmed"],
    ["unknown-lost", "unknown", "failed"],
  ] as const)("%s: submit is %s, later check is %s", async (simulate, onSubmit, onCheck) => {
    const payer = new SimulatedPayer();
    const prepared = await payer.prepare({ to: "any", lamports: 5n, simulate });
    expect(prepared.signature).toMatch(new RegExp(`^simulated-${simulate}-[0-9a-f-]{36}$`));
    expect((await payer.submit(prepared)).status).toBe(onSubmit);
    expect((await payer.check(prepared)).status).toBe(onCheck);
  });

  it("uses the exact reasons from the behavior table", async () => {
    const payer = new SimulatedPayer();
    const run = async (simulate: "fail" | "unknown-landed" | "unknown-lost") => {
      const prepared = await payer.prepare({ to: "any", lamports: 5n, simulate });
      return [await payer.submit(prepared), await payer.check(prepared)];
    };
    expect(await run("fail")).toEqual([
      { status: "failed", reason: "simulated transfer failure" },
      { status: "failed", reason: "simulated transfer failure" },
    ]);
    expect(await run("unknown-landed")).toEqual([
      { status: "unknown", reason: "simulated confirmation timeout" },
      { status: "confirmed" },
    ]);
    expect(await run("unknown-lost")).toEqual([
      { status: "unknown", reason: "simulated confirmation timeout" },
      { status: "failed", reason: "simulated blockhash expired" },
    ]);
  });

  it("defaults to confirm, block height 0n, and reports its mode and address", async () => {
    const payer = new SimulatedPayer();
    expect(payer.mode).toBe("simulated");
    expect(payer.address).toBe("simulated-treasury");
    const prepared = await payer.prepare({ to: "any", lamports: 5n });
    expect(prepared.signature).toMatch(/^simulated-confirm-[0-9a-f-]{36}$/);
    expect(prepared.lastValidBlockHeight).toBe(0n);
    expect((await payer.submit(prepared)).status).toBe("confirmed");
  });

  it("is stateless: a fresh instance reads the behavior back from the signature", async () => {
    const prepared = await new SimulatedPayer().prepare({ to: "any", lamports: 5n, simulate: "unknown-lost" });
    expect((await new SimulatedPayer().check(prepared)).status).toBe("failed");
  });

  it("never throws from submit/check on an unrecognised signature; it reports unknown", async () => {
    const payer = new SimulatedPayer();
    const bogus: PreparedTransfer = { signature: "not-simulated", lastValidBlockHeight: 0n, serialized: new Uint8Array() };
    expect((await payer.submit(bogus)).status).toBe("unknown");
    expect((await payer.check(bogus)).status).toBe("unknown");
  });

  it("prepare refuses an unknown simulated behavior", async () => {
    await expect(new SimulatedPayer().prepare({ to: "any", lamports: 5n, simulate: "bogus" as any })).rejects.toThrow();
  });
});

describe("createPayerFromEnv", () => {
  const REQUIRES = "PAYMENTS_MODE=solana requires SOLANA_RPC_URL and TREASURY_WALLET_SECRET_KEY";

  beforeEach(() => stubConnection());
  afterEach(() => vi.restoreAllMocks());

  it("defaults to simulated", () => expect(createPayerFromEnv({})).toBeInstanceOf(SimulatedPayer));
  it("accepts simulated explicitly", () =>
    expect(createPayerFromEnv({ PAYMENTS_MODE: "simulated" })).toBeInstanceOf(SimulatedPayer));
  it("solana mode requires its env", () =>
    expect(() => createPayerFromEnv({ PAYMENTS_MODE: "solana" })).toThrow(/requires SOLANA_RPC_URL and TREASURY_WALLET_SECRET_KEY/));
  it("rejects unknown modes", () =>
    expect(() => createPayerFromEnv({ PAYMENTS_MODE: "manual" })).toThrow("PAYMENTS_MODE must be simulated or solana"));

  it.each([
    [{ PAYMENTS_MODE: "solana" }],
    [{ PAYMENTS_MODE: "solana", SOLANA_RPC_URL: RPC_URL }],
    [{ PAYMENTS_MODE: "solana", TREASURY_WALLET_SECRET_KEY: TREASURY_SECRET }],
    [{ PAYMENTS_MODE: "solana", SOLANA_RPC_URL: RPC_URL, TREASURY_WALLET_SECRET_KEY: "" }],
    [{ PAYMENTS_MODE: "solana", SOLANA_RPC_URL: "", TREASURY_WALLET_SECRET_KEY: TREASURY_SECRET }],
  ])("solana mode with incomplete env %# throws the exact message", async (env) => {
    expect((await caught(() => createPayerFromEnv(env))).message).toBe(REQUIRES);
  });

  it.each([["manual"], ["SOLANA"], ["Simulated"], [""]])("mode %j throws the exact message", async (mode) => {
    expect((await caught(() => createPayerFromEnv({ PAYMENTS_MODE: mode }))).message).toBe(
      "PAYMENTS_MODE must be simulated or solana",
    );
  });

  it("solana mode with full env builds a SolanaPayer without touching the network", () => {
    const payer = createPayerFromEnv({
      PAYMENTS_MODE: "solana",
      SOLANA_RPC_URL: RPC_URL,
      TREASURY_WALLET_SECRET_KEY: TREASURY_SECRET,
    });
    expect(payer).toBeInstanceOf(SolanaPayer);
    expect(payer.mode).toBe("solana");
    expect(payer.address).toBe(treasury.publicKey.toBase58());
    for (const name of STUBBED) expect(Connection.prototype[name as keyof Connection]).not.toHaveBeenCalled();
  });

  it("an invalid secret key throws without echoing the key", async () => {
    const secret = "not-a-real-key-0OIl";
    const err = await caught(() =>
      createPayerFromEnv({ PAYMENTS_MODE: "solana", SOLANA_RPC_URL: RPC_URL, TREASURY_WALLET_SECRET_KEY: secret }),
    );
    expect(err.message).toBe("TREASURY_WALLET_SECRET_KEY is not a valid base58 secret key");
    expect(err.message).not.toContain(secret);
  });
});

describe("SolanaPayer (Connection stubbed with vi.spyOn(Connection.prototype, …))", () => {
  let rpc: ReturnType<typeof stubConnection> & { getBlockHeight: ReturnType<typeof stubBlockHeight> };
  let payer: SolanaPayer;
  const signature = bs58.encode(new Uint8Array(64).fill(1));

  beforeEach(() => {
    payer = new SolanaPayer(RPC_URL, TREASURY_SECRET);
    rpc = { ...stubConnection(), getBlockHeight: stubBlockHeight(payer) };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const stubPrepare = (balance: number) => {
    rpc.getLatestBlockhash.mockResolvedValue({ blockhash: BLOCKHASH, lastValidBlockHeight: 100 });
    rpc.getBalance.mockResolvedValue(balance);
  };
  const prepare = async (lamports = 1000n) => {
    stubPrepare(1_000_000);
    return payer.prepare({ to: recipient, lamports });
  };

  it("prepare signs without broadcasting", async () => {
    stubPrepare(1_000_000);
    const prepared = await payer.prepare({ to: recipient, lamports: 1000n });
    expect(bs58.decode(prepared.signature)).toHaveLength(64);
    expect(prepared.lastValidBlockHeight).toBe(100n);
    expect(rpc.getLatestBlockhash).toHaveBeenCalledWith("confirmed");
    for (const name of ["sendRawTransaction", "sendTransaction", "sendEncodedTransaction"] as const) {
      expect(rpc[name]).not.toHaveBeenCalled();
    }
  });

  it("prepare's signature is the transaction's first signature over a correct, signed transfer", async () => {
    const prepared = await prepare(1234n);
    const tx = Transaction.from(prepared.serialized);
    expect(tx.verifySignatures()).toBe(true);
    expect(bs58.encode(tx.signature!)).toBe(prepared.signature);
    expect(tx.recentBlockhash).toBe(BLOCKHASH);
    expect(tx.feePayer!.toBase58()).toBe(treasury.publicKey.toBase58());
    expect(tx.instructions).toHaveLength(1);
    const transfer = SystemInstruction.decodeTransfer(tx.instructions[0]!);
    expect(transfer.fromPubkey.toBase58()).toBe(treasury.publicKey.toBase58());
    expect(transfer.toPubkey.toBase58()).toBe(recipient);
    expect(BigInt(transfer.lamports)).toBe(1234n);
  });

  it("prepare refuses when the treasury cannot cover amount plus fee", async () => {
    stubPrepare(1000);
    await expect(payer.prepare({ to: recipient, lamports: 1000n })).rejects.toThrow("Treasury balance too low");
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("prepare's fee reserve is exactly 5000 lamports", async () => {
    stubPrepare(1000 + 4999);
    await expect(payer.prepare({ to: recipient, lamports: 1000n })).rejects.toThrow("Treasury balance too low");
    stubPrepare(1000 + 5000);
    await expect(payer.prepare({ to: recipient, lamports: 1000n })).resolves.toMatchObject({ lastValidBlockHeight: 100n });
  });

  it("the expiry margin is 150 blocks", () => expect(EXPIRY_MARGIN_BLOCKS).toBe(150));

  // lastValidBlockHeight is 100 in every row.
  it.each([
    [{ confirmationStatus: "confirmed", err: null }, 50, "confirmed"],
    [{ confirmationStatus: "finalized", err: null }, 50, "confirmed"],
    [{ confirmationStatus: "processed", err: null }, 50, "unknown"],
    [{ confirmationStatus: "confirmed", err: { InstructionError: [0, "x"] } }, 50, "failed"],
    [{ confirmationStatus: "finalized", err: { InstructionError: [0, "x"] } }, 50, "failed"],
    // An error seen only at `processed` may sit on a fork that is dropped; the same transaction can still land.
    [{ confirmationStatus: "processed", err: { InstructionError: [0, { Custom: 1 }] } }, 50, "unknown"],
    [{ confirmationStatus: "processed", err: { InstructionError: [0, { Custom: 1 }] } }, 251, "unknown"],
    [{ err: { InstructionError: [0, { Custom: 1 }] } }, 50, "unknown"], // no confirmationStatus at all
    [null, 251, "failed"], // no status and the height is past lastValid + margin: it can never land
    [null, 250, "unknown"], // at lastValid + margin a lagging status node may still be catching up
    [null, 101, "unknown"], // past lastValid but inside the margin
    [null, 100, "unknown"], // at lastValidBlockHeight it may still land
    [null, 50, "unknown"], // no status yet and it may still land
  ])("check maps status %j at block height %i to %s", async (s, height, expected) => {
    rpc.getSignatureStatuses.mockResolvedValue(status(s && { slot: 1, confirmations: 1, ...s }));
    rpc.getBlockHeight.mockResolvedValue(height);
    expect((await payer.check({ signature, lastValidBlockHeight: 100n })).status).toBe(expected);
    expect(rpc.getSignatureStatuses).toHaveBeenCalledWith([signature], { searchTransactionHistory: true });
  });

  it("a bounded missing-status check can only refund within recent RPC history", async () => {
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    const input = { signature, lastValidBlockHeight: 100n, maxExpiryAgeBlocks: 300 };
    rpc.getEpochInfo.mockResolvedValue(epochInfo(400));
    rpc.getBlockHeight.mockResolvedValue(400);
    expect((await payer.check(input)).status).toBe("failed");
    rpc.getEpochInfo.mockResolvedValue(epochInfo(401));
    rpc.getBlockHeight.mockResolvedValue(401);
    expect((await payer.check(input)).status).toBe("unknown");
    rpc.getSignatureStatuses.mockResolvedValue(status(confirmedStatus));
    expect((await payer.check(input)).status).toBe("confirmed");
  });

  it("keeps a missing signature unknown when history expires during the status read", async () => {
    let height = 399;
    rpc.getEpochInfo.mockImplementation(async () => epochInfo(height, 490));
    rpc.getBlockHeight.mockImplementation(async () => height);
    rpc.getSignatureStatuses.mockImplementation(async () => {
      height = 401;
      return { context: { slot: 500 }, value: [null] };
    });
    const outcome = await payer.check({ signature, lastValidBlockHeight: 100n, maxExpiryAgeBlocks: 300 });
    expect(outcome.status).toBe("unknown");
    expect(rpc.getBlockHeight).toHaveBeenLastCalledWith({ commitment: "confirmed", minContextSlot: 500 });
  });

  it("keeps a missing signature unknown when its status node is behind the expiry sample", async () => {
    rpc.getEpochInfo.mockResolvedValue(epochInfo(260, 280));
    rpc.getBlockHeight.mockResolvedValue(260);
    rpc.getSignatureStatuses.mockResolvedValue({ context: { slot: 95 }, value: [null] });

    const outcome = await payer.check({ signature, lastValidBlockHeight: 100n, maxExpiryAgeBlocks: 300 });
    expect(outcome.status).toBe("unknown");
    expect(rpc.getEpochInfo).toHaveBeenCalledWith("confirmed");
  });

  it.each([
    { value: [] },
    { value: [null, confirmedStatus] },
    { value: [confirmedStatus, null] },
  ])("keeps a mismatched number of signature statuses unknown (%j)", async ({ value }) => {
    rpc.getEpochInfo.mockResolvedValue(epochInfo(260));
    rpc.getBlockHeight.mockResolvedValue(260);
    rpc.getSignatureStatuses.mockResolvedValue({ context: { slot: 300 }, value });

    const outcome = await payer.check({ signature, lastValidBlockHeight: 100n, maxExpiryAgeBlocks: 300 });
    expect(outcome.status).toBe("unknown");
  });

  it("submit also keeps an old missing signature unknown", async () => {
    vi.useFakeTimers();
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getEpochInfo.mockResolvedValue(epochInfo(10000));
    rpc.getBlockHeight.mockResolvedValue(10000);
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    const outcome = payer.submit(prepared);
    await vi.advanceTimersByTimeAsync(60000);
    expect((await outcome).status).toBe("unknown");
  });

  it("a proxy error wrapped by web3 as SendTransactionError can still have been forwarded", async () => {
    const prepared = await prepare();
    rpc.sendRawTransaction.mockRejectedValue(new SendTransactionError({
      action: "simulate", signature: "", transactionMessage: "Upstream timed out", logs: [],
    }));
    expect((await payer.submit(prepared)).status).toBe("unknown");
  });

  it("check uses the exact reasons", async () => {
    rpc.getSignatureStatuses.mockResolvedValue(status({ ...confirmedStatus, err: { InstructionError: [0, "x"] } }));
    rpc.getBlockHeight.mockResolvedValue(50);
    expect(await payer.check({ signature, lastValidBlockHeight: 100n })).toEqual({
      status: "failed",
      reason: "Transaction failed on chain",
    });
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    rpc.getBlockHeight.mockResolvedValue(251);
    expect(await payer.check({ signature, lastValidBlockHeight: 100n })).toEqual({
      status: "failed",
      reason: "Blockhash expired before the transaction landed",
    });
    expect(rpc.getBlockHeight).toHaveBeenCalledWith("confirmed");
  });

  it("check reads the block height BEFORE the signature status (order is pinned)", async () => {
    const calls: string[] = [];
    rpc.getBlockHeight.mockImplementation(async () => {
      calls.push("getBlockHeight");
      return 251;
    });
    rpc.getSignatureStatuses.mockImplementation(async () => {
      calls.push("getSignatureStatuses");
      return status(null);
    });
    await payer.check({ signature, lastValidBlockHeight: 100n });
    expect(calls).toEqual(["getBlockHeight", "getSignatureStatuses"]);
  });

  it("check turns an RPC error into unknown, never a throw", async () => {
    rpc.getSignatureStatuses.mockRejectedValue(new Error("503 Service Unavailable"));
    rpc.getBlockHeight.mockResolvedValue(50);
    expect((await payer.check({ signature, lastValidBlockHeight: 100n })).status).toBe("unknown");
  });

  it("check turns a block-height RPC error into unknown, never failed", async () => {
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    rpc.getBlockHeight.mockRejectedValue(new Error("fetch failed"));
    expect((await payer.check({ signature, lastValidBlockHeight: 100n })).status).toBe("unknown");
  });

  it("check survives non-Error rejections", async () => {
    rpc.getSignatureStatuses.mockRejectedValue(Object.create(null));
    rpc.getBlockHeight.mockRejectedValue(undefined);
    expect((await payer.check({ signature, lastValidBlockHeight: 100n })).status).toBe("unknown");
  });

  it("submit reports a preflight rejection as failed and any other send error as unknown", async () => {
    const prepared = await prepare();
    const preflight = new SendTransactionError({
      action: "simulate",
      signature: "",
      transactionMessage: "Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.",
      logs: [],
    });
    rpc.sendRawTransaction.mockRejectedValueOnce(preflight);
    expect(await payer.submit(prepared)).toEqual({ status: "failed", reason: preflight.message });

    rpc.sendRawTransaction.mockRejectedValueOnce(new Error("socket hang up"));
    const outcome = await payer.submit(prepared);
    expect(outcome.status).toBe("unknown");
    expect((outcome as { reason: string }).reason).toContain("socket hang up");
    expect(rpc.getSignatureStatuses).not.toHaveBeenCalled();
    expect(rpc.sendRawTransaction).toHaveBeenCalledWith(prepared.serialized, { maxRetries: 3 });
  });

  it("submit treats an 'already processed' preflight rejection as unknown: it may already have landed", async () => {
    const prepared = await prepare();
    rpc.sendRawTransaction.mockRejectedValueOnce(
      new SendTransactionError({
        action: "simulate",
        signature: "",
        transactionMessage: "Transaction simulation failed: This transaction has already been processed",
        logs: [],
      }),
    );
    expect((await payer.submit(prepared)).status).toBe("unknown");
  });

  it.each([
    ["a string", "boom"],
    ["undefined", undefined],
    ["null", null],
    ["a null-prototype object", Object.create(null)],
    ["an object whose toString throws", { toString() { throw new Error("nope"); } }],
  ])("submit never throws when sendRawTransaction rejects with %s", async (_label, value) => {
    const prepared = await prepare();
    rpc.sendRawTransaction.mockRejectedValueOnce(value);
    const outcome = await payer.submit(prepared);
    expect(outcome.status).toBe("unknown");
  });

  it("submit never throws when sendRawTransaction throws synchronously", async () => {
    const prepared = await prepare();
    rpc.sendRawTransaction.mockImplementationOnce(() => {
      throw new Error("sync explosion");
    });
    expect((await payer.submit(prepared)).status).toBe("unknown");
  });

  it("submit returns confirmed once the signature is confirmed", async () => {
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getSignatureStatuses.mockResolvedValue(status(confirmedStatus));
    rpc.getEpochInfo.mockResolvedValue(epochInfo(50));
    expect(await payer.submit(prepared)).toEqual({ status: "confirmed" });
  });

  it("submit returns failed when the transaction errors on chain", async () => {
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getSignatureStatuses.mockResolvedValue(status({ ...confirmedStatus, err: { InstructionError: [0, "x"] } }));
    rpc.getEpochInfo.mockResolvedValue(epochInfo(50));
    expect(await payer.submit(prepared)).toEqual({ status: "failed", reason: "Transaction failed on chain" });
  });

  it("submit polls every 2 seconds and returns the first definite outcome", async () => {
    vi.useFakeTimers();
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getEpochInfo.mockResolvedValue(epochInfo(50));
    rpc.getSignatureStatuses
      .mockResolvedValueOnce(status(null))
      .mockResolvedValueOnce(status(null))
      .mockResolvedValue(status(confirmedStatus));
    let settled = false;
    const pending = payer.submit(prepared).then((o) => ((settled = true), o));
    await vi.advanceTimersByTimeAsync(1999);
    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toEqual({ status: "confirmed" });
    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(3);
  });

  it("a confirmation timeout is unknown, not failed: polls for 60 seconds then returns the last unknown", async () => {
    vi.useFakeTimers();
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    rpc.getEpochInfo.mockResolvedValue(epochInfo(50)); // blockhash still valid the whole time
    let settled = false;
    const pending = payer.submit(prepared).then((o) => ((settled = true), o));
    await vi.advanceTimersByTimeAsync(58_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    const outcome = await pending;
    expect(outcome.status).toBe("unknown");
    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(31); // t = 0, 2, …, 60 s
  });

  it("submit does not call a processed-only error failed: the fork is dropped and the transfer lands", async () => {
    vi.useFakeTimers();
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getEpochInfo.mockResolvedValue(epochInfo(50));
    rpc.getSignatureStatuses
      .mockResolvedValueOnce(
        status({ slot: 1, confirmations: 0, confirmationStatus: "processed", err: { InstructionError: [0, { Custom: 1 }] } }),
      )
      .mockResolvedValueOnce(status(null)) // minority fork dropped
      .mockResolvedValue(status(confirmedStatus)); // landed on the majority fork
    const pending = payer.submit(prepared);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await pending).toEqual({ status: "confirmed" });
  });

  it("submit stays unknown while the height is past lastValid but inside the expiry margin", async () => {
    vi.useFakeTimers();
    const prepared = await prepare(); // lastValidBlockHeight 100
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    rpc.getEpochInfo.mockResolvedValue(epochInfo(250));
    const pending = payer.submit(prepared);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await pending).status).toBe("unknown");
  });

  it("submit reports the blockhash expiring during polling as failed", async () => {
    vi.useFakeTimers();
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getSignatureStatuses.mockResolvedValue(status(null));
    rpc.getEpochInfo.mockResolvedValueOnce(epochInfo(99)).mockResolvedValue(epochInfo(251));
    rpc.getBlockHeight.mockResolvedValue(251);
    const pending = payer.submit(prepared);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await pending).toEqual({ status: "failed", reason: "Blockhash expired before the transaction landed" });
  });

  it("submit turns RPC errors while polling into unknown, never a throw or failed", async () => {
    vi.useFakeTimers();
    const prepared = await prepare();
    rpc.sendRawTransaction.mockResolvedValue(prepared.signature);
    rpc.getSignatureStatuses.mockRejectedValue(new Error("429 Too Many Requests"));
    rpc.getEpochInfo.mockRejectedValue("not even an Error");
    const pending = payer.submit(prepared);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await pending).status).toBe("unknown");
  });
});

describe("devnet-payer-check guard (offline)", () => {
  it("importing the script runs nothing", async () => {
    const spies = stubConnection();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    try {
      await import("../../backend/scripts/devnet-payer-check");
      expect(exit).not.toHaveBeenCalled();
      for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each([
    [undefined],
    [""],
    ["https://api.mainnet-beta.solana.com"],
    ["http://127.0.0.1:8899"],
    ["https://mainnet.example.com/devnet"],
    ["https://devnet-proxy.mainnet.example.com"],
    ["not a url devnet"],
  ])("assertDevnetUrl rejects %j", async (url) => {
    const { assertDevnetUrl } = await import("../../backend/scripts/devnet-payer-check");
    expect(() => assertDevnetUrl(url)).toThrow(/devnet/);
  });

  it("assertDevnetUrl accepts the public devnet endpoint", async () => {
    const { assertDevnetUrl } = await import("../../backend/scripts/devnet-payer-check");
    expect(() => assertDevnetUrl("https://api.devnet.solana.com")).not.toThrow();
  });
});
