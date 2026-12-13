// @vitest-environment node
import { expect, it, vi } from "vitest";
import { payTaskBudget } from "@/lib/funding";
import {
  Connection,
  PublicKey,
  SystemInstruction,
  Transaction,
} from "@solana/web3.js";

// The shared browser-test cleanup expects localStorage even in the Node environment.
vi.stubGlobal("localStorage", { clear: () => {} });

it("sends the requested transfer and reports its signature before a failed confirmation", async () => {
  const payer = new PublicKey(new Uint8Array(32).fill(1));
  const treasury = new PublicKey(new Uint8Array(32).fill(2));
  const onSignature = vi.fn();
  const confirmTransaction = vi.fn(async () => {
    expect(onSignature).toHaveBeenCalledWith("sig-transfer");
    return { value: { err: "AccountNotFound" } };
  });
  const rpc = { confirmTransaction } as unknown as Connection;
  const sendTransaction = vi.fn(
    async (tx: Transaction, connection: Connection) => {
      expect(connection).toBe(rpc);
      expect(tx.instructions).toHaveLength(1);
      expect(SystemInstruction.decodeTransfer(tx.instructions[0]!)).toEqual({
        fromPubkey: payer,
        toPubkey: treasury,
        lamports: 500000000n,
      });
      return "sig-transfer";
    },
  );
  await expect(
    payTaskBudget({
      connection: rpc,
      wallet: { publicKey: payer, sendTransaction },
      treasuryAddress: treasury.toBase58(),
      lamports: 500000000n,
      onSignature,
    }),
  ).rejects.toThrow("failed to confirm");
  expect(confirmTransaction).toHaveBeenCalledWith("sig-transfer", "confirmed");
});

it("rejects payment from the treasury wallet without asking it to send", async () => {
  const treasury = new PublicKey(new Uint8Array(32).fill(2));
  const sendTransaction = vi.fn(async () => "unused-signature");
  const confirmTransaction = vi.fn(async () => ({ value: { err: null } }));
  const onSignature = vi.fn();

  await expect(
    payTaskBudget({
      connection: { confirmTransaction } as unknown as Connection,
      wallet: { publicKey: treasury, sendTransaction },
      treasuryAddress: treasury.toBase58(),
      lamports: 500000000n,
      onSignature,
    }),
  ).rejects.toThrow(
    "Use a wallet other than the treasury to pay for this task.",
  );
  expect(sendTransaction).not.toHaveBeenCalled();
  expect(confirmTransaction).not.toHaveBeenCalled();
  expect(onSignature).not.toHaveBeenCalled();
});
