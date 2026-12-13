// Opt-in devnet funding smoke check. Never imported for side effects.
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import bs58 from "bs58";
import { parse } from "dotenv";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  SolanaFundingVerifier,
  type FundingCheck,
} from "../src/solana/funding";
import { SolanaPayer } from "../src/solana/payer";
import { assertDevnetUrl } from "./devnet-payer-check";

export { assertDevnetUrl };

export function loadDevnetWallets(env: NodeJS.ProcessEnv) {
  const rpcUrl = assertDevnetUrl(env.SOLANA_RPC_URL);
  if (!env.TREASURY_WALLET_SECRET_KEY || !env.DEVNET_CUSTOMER_SECRET_KEY) {
    throw new Error("Both treasury and customer devnet keys are required");
  }
  const treasury = new SolanaPayer(rpcUrl, env.TREASURY_WALLET_SECRET_KEY);
  const customer = new SolanaPayer(rpcUrl, env.DEVNET_CUSTOMER_SECRET_KEY);
  if (customer.address === treasury.address)
    throw new Error("Use distinct treasury and customer wallets");
  return { rpcUrl, treasury, customer };
}

export async function sendConfirmedDevnetTransfer(
  payer: SolanaPayer,
  to: string,
  lamports: bigint,
): Promise<string> {
  const transfer = await payer.prepare({ to, lamports });
  console.log(`      signature ${transfer.signature}`);
  const outcome = await payer.submit(transfer);
  if (outcome.status !== "confirmed")
    throw new Error(`Transfer outcome: ${outcome.status}`);
  return transfer.signature;
}

async function waitForReceipt(
  verifier: SolanaFundingVerifier,
  input: Parameters<SolanaFundingVerifier["verify"]>[0],
) {
  for (let attempt = 1; ; attempt++) {
    const result = await verifier.verify(input);
    if (
      result.ok ||
      result.reason !== "Transaction not found" ||
      attempt === 10
    )
      return result;
    await delay(1000);
  }
}

function expectRejection(result: FundingCheck, reason: string) {
  if (result.ok || result.reason !== reason)
    throw new Error("Unexpected receipt verification result");
}

export async function runFundingChecks(
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const { rpcUrl, treasury, customer } = loadDevnetWallets(env);
  const verifier = new SolanaFundingVerifier(rpcUrl, treasury.address);
  const connection = new Connection(rpcUrl, "confirmed");
  const lamports = 1_000_000n;
  let signature: string;
  let failures = 0;
  const check = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      console.log(`PASS  ${name}`);
    } catch {
      // RPC exceptions may contain endpoint credentials. Log public check names only.
      failures++;
      console.error(`FAIL  ${name}`);
    }
  };
  await check(
    "1. Confirm and verify a 0.001 SOL customer deposit",
    async () => {
      if (
        (await connection.getBalance(new PublicKey(customer.address))) <
        20_000_000
      ) {
        throw new Error("Customer requires 0.02 devnet SOL");
      }
      signature = await sendConfirmedDevnetTransfer(
        customer,
        treasury.address,
        lamports,
      );
      const result = await waitForReceipt(verifier, {
        signature,
        payerAddress: customer.address,
        expectedLamports: lamports,
      });
      if (!result.ok || result.lamports < lamports)
        throw new Error("Deposit unverified");
    },
  );
  await check("2. Reject the deposit for twice its value", async () => {
    if (!signature) throw new Error("Missing deposit");
    expectRejection(
      await verifier.verify({
        signature,
        payerAddress: customer.address,
        expectedLamports: 2n * lamports,
      }),
      "Transfer amount below task budget",
    );
  });
  await check("3. Reject the deposit for another payer", async () => {
    if (!signature) throw new Error("Missing deposit");
    expectRejection(
      await verifier.verify({
        signature,
        payerAddress: treasury.address,
        expectedLamports: lamports,
      }),
      "No transfer to the treasury from this address",
    );
  });
  await check("4. Reject a treasury payout as a customer deposit", async () => {
    const payout = await sendConfirmedDevnetTransfer(
      treasury,
      customer.address,
      1000n,
    );
    expectRejection(
      await waitForReceipt(verifier, {
        signature: payout,
        payerAddress: customer.address,
        expectedLamports: 1000n,
      }),
      "No transfer to the treasury from this address",
    );
  });
  await check("5. Reject a never-broadcast signature", async () => {
    expectRejection(
      await verifier.verify({
        signature: bs58.encode(randomBytes(64)),
        payerAddress: customer.address,
        expectedLamports: lamports,
      }),
      "Transaction not found",
    );
  });
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAIL`);
  return failures === 0;
}

const invokedPath = process.argv[1];
const isMain = (() => {
  try {
    return (
      !!invokedPath &&
      realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();
if (isMain) {
  try {
    const env = parse(readFileSync(new URL("../.env", import.meta.url)));
    if (!(await runFundingChecks(env))) process.exitCode = 1;
  } catch {
    console.error(
      "FAIL  funding check setup: check the devnet URL and wallet configuration in apps/backend/.env",
    );
    process.exitCode = 1;
  }
}
