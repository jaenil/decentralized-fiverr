// Devnet payer check: run by a person, never by tests or CI.
//   npm run devnet:payer -w backend
// Builds a SolanaPayer from apps/backend/.env and prints PASS/FAIL for four checks; exits non-zero on
// any FAIL. Refuses to run unless SOLANA_RPC_URL is a devnet endpoint. Prints only public addresses,
// signatures and lamport amounts: never a secret key, never the RPC URL (it may carry an API key).
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import bs58 from "bs58";
import { config } from "dotenv";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { SolanaPayer } from "../src/solana/payer";

const MIN_TREASURY_LAMPORTS = BigInt(LAMPORTS_PER_SOL) / 20n; // 0.05 SOL
const TEST_TRANSFER_LAMPORTS = 1000n;

/** Pure guard, unit-tested offline: the host must name devnet and nothing may mention mainnet. */
export function assertDevnetUrl(url: string | undefined): string {
  const refuse = () =>
    new Error("Refusing to run: SOLANA_RPC_URL must be a devnet endpoint (its host must contain \"devnet\")");
  if (!url) throw refuse();
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw refuse();
  }
  if (!host.includes("devnet") || url.toLowerCase().includes("mainnet")) throw refuse();
  return url;
}

/** Recipient: DEVNET_CHECK_RECIPIENT, else the public address of DEVNET_CUSTOMER_SECRET_KEY. */
function recipientFrom(env: NodeJS.ProcessEnv): string {
  const explicit = env["DEVNET_CHECK_RECIPIENT"];
  if (explicit) return new PublicKey(explicit).toBase58();
  const customer = env["DEVNET_CUSTOMER_SECRET_KEY"];
  if (customer) {
    try {
      return Keypair.fromSecretKey(bs58.decode(customer)).publicKey.toBase58();
    } catch {
      throw new Error("DEVNET_CUSTOMER_SECRET_KEY is not a valid base58 secret key");
    }
  }
  throw new Error("Set DEVNET_CHECK_RECIPIENT (or DEVNET_CUSTOMER_SECRET_KEY) in apps/backend/.env");
}

async function main(): Promise<void> {
  config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../.env") });
  const rpcUrl = assertDevnetUrl(process.env["SOLANA_RPC_URL"]);
  const secret = process.env["TREASURY_WALLET_SECRET_KEY"];
  if (!secret) throw new Error("TREASURY_WALLET_SECRET_KEY is required");

  // Error text from the RPC client can include the URL; strip it before printing.
  const safe = (e: unknown): string => {
    const text = e instanceof Error ? e.message : String(e);
    return text.split(rpcUrl).join("<rpc-url>");
  };

  const payer = new SolanaPayer(rpcUrl, secret);
  const connection = new Connection(rpcUrl, "confirmed");
  const treasury = new PublicKey(payer.address);
  const balanceOf = async () => BigInt(await connection.getBalance(treasury, "confirmed"));

  console.log(`devnet host: ${new URL(rpcUrl).hostname}`);
  console.log(`treasury:    ${payer.address}`);

  let failures = 0;
  const run = async (name: string, body: () => Promise<string>) => {
    try {
      console.log(`PASS  ${name}: ${await body()}`);
    } catch (e) {
      failures += 1;
      console.log(`FAIL  ${name}: ${safe(e)}`);
    }
  };

  await run("1. treasury balance is at least 0.05 SOL", async () => {
    const balance = await balanceOf();
    if (balance < MIN_TREASURY_LAMPORTS) {
      throw new Error(`balance ${balance} lamports is below ${MIN_TREASURY_LAMPORTS}`);
    }
    return `${balance} lamports`;
  });

  await run("2. prepare + submit 1000 lamports confirms, and check agrees", async () => {
    const to = recipientFrom(process.env);
    const prepared = await payer.prepare({ to, lamports: TEST_TRANSFER_LAMPORTS });
    console.log(`      recipient ${to}, signature ${prepared.signature}`);
    const submitted = await payer.submit(prepared);
    if (submitted.status !== "confirmed") {
      throw new Error(`submit returned ${JSON.stringify(submitted)}`);
    }
    const checked = await payer.check({
      signature: prepared.signature,
      lastValidBlockHeight: prepared.lastValidBlockHeight,
    });
    if (checked.status !== "confirmed") {
      throw new Error(`check returned ${JSON.stringify(checked)}`);
    }
    return `signature ${prepared.signature}`;
  });

  await run("3. check on a never-broadcast signature with lastValidBlockHeight 0 is failed (expired)", async () => {
    const signature = bs58.encode(randomBytes(64));
    const outcome = await payer.check({ signature, lastValidBlockHeight: 0n });
    const expected = { status: "failed", reason: "Blockhash expired before the transaction landed" };
    if (JSON.stringify(outcome) !== JSON.stringify(expected)) {
      throw new Error(`check returned ${JSON.stringify(outcome)}`);
    }
    return `${signature} -> failed`;
  });

  await run("4. prepare beyond the treasury balance throws and broadcasts nothing", async () => {
    const before = await balanceOf();
    let message: string | undefined;
    try {
      await payer.prepare({ to: recipientFrom(process.env), lamports: before + 1n });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    if (message !== "Treasury balance too low") {
      throw new Error(`prepare ${message === undefined ? "did not throw" : `threw ${JSON.stringify(message)}`}`);
    }
    const after = await balanceOf();
    if (after !== before) {
      throw new Error(`treasury balance changed from ${before} to ${after}`);
    }
    return `threw "Treasury balance too low"; balance unchanged at ${after} lamports`;
  });

  console.log(failures === 0 ? "ALL PASS" : `${failures} FAIL`);
  process.exitCode = failures === 0 ? 0 : 1;
}

// Run only when executed directly (tsx scripts/devnet-payer-check.ts), never on import from tests.
const invokedPath = process.argv[1];
const isMain = (() => {
  if (!invokedPath) return false;
  try {
    return realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().catch((e: unknown) => {
    // Setup errors (guard, missing env, invalid key) carry no secrets.
    console.error(`FAIL  setup: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
