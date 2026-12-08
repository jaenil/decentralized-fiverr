import { Connection, SystemProgram } from "@solana/web3.js";
import type { Payer } from "./payer";

export type FundingCheck =
  { ok: true; lamports: bigint } | { ok: false; reason: string };
interface FundingInput {
  signature: string;
  payerAddress: string;
  expectedLamports: bigint;
}

export interface FundingVerifier {
  verify(input: FundingInput): Promise<FundingCheck>;
}

export class SimulatedFundingVerifier implements FundingVerifier {
  async verify({
    signature,
    expectedLamports,
  }: FundingInput): Promise<FundingCheck> {
    return signature.length > 0
      ? { ok: true, lamports: expectedLamports }
      : { ok: false, reason: "Payment signature is required" };
  }
}

export class SolanaFundingVerifier implements FundingVerifier {
  private readonly connection: Connection;

  constructor(
    rpcUrl: string,
    private readonly treasuryAddress: string,
  ) {
    this.connection = new Connection(rpcUrl, "confirmed");
  }

  async verify({
    signature,
    payerAddress,
    expectedLamports,
  }: FundingInput): Promise<FundingCheck> {
    try {
      const tx = await this.connection.getParsedTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (!tx) return { ok: false, reason: "Transaction not found" };
      if (tx.meta?.err !== null)
        return { ok: false, reason: "Transaction failed on chain" };

      let largest: bigint | undefined;
      const instructions = [
        ...tx.transaction.message.instructions,
        ...(tx.meta.innerInstructions ?? []).flatMap(group => group.instructions),
      ];
      for (const ix of instructions) {
        if (
          !("parsed" in ix) ||
          ix.program !== "system" ||
          !ix.programId.equals(SystemProgram.programId) ||
          ix.parsed?.type !== "transfer"
        )
          continue;
        const info = ix.parsed.info;
        if (
          payerAddress === this.treasuryAddress ||
          info?.source !== payerAddress ||
          info.destination !== this.treasuryAddress ||
          !Number.isSafeInteger(info.lamports) ||
          info.lamports < 0
        )
          continue;
        const lamports = BigInt(info.lamports);
        if (largest === undefined || lamports > largest) largest = lamports;
      }
      if (largest === undefined)
        return {
          ok: false,
          reason: "No transfer to the treasury from this address",
        };
      if (largest < expectedLamports)
        return { ok: false, reason: "Transfer amount below task budget" };
      return { ok: true, lamports: largest };
    } catch {
      return { ok: false, reason: "Could not reach Solana RPC" };
    }
  }
}

export function createFundingVerifier(
  payer: Payer,
  env: NodeJS.ProcessEnv = process.env,
): FundingVerifier {
  if (payer.mode === "simulated") return new SimulatedFundingVerifier();
  const rpcUrl = env["SOLANA_RPC_URL"];
  if (!rpcUrl) throw new Error("PAYMENTS_MODE=solana requires SOLANA_RPC_URL");
  return new SolanaFundingVerifier(rpcUrl, payer.address);
}
