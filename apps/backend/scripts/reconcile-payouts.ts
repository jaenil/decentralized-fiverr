import { db } from "../src/prisma/db";
import { reconcileAllProcessing } from "../src/services/payouts";
import { createPayerFromEnv } from "../src/solana/payer";

try {
  const payouts = await reconcileAllProcessing({ payer: createPayerFromEnv() });
  for (const payout of payouts)
    console.log(`Payout ${payout.id} ${payout.status} ${payout.amount} lamports ${payout.signature}`);
} catch {
  console.error("Could not reconcile payouts. Check the payment configuration and database connection.");
  process.exitCode = 1;
} finally {
  await db.close();
}
