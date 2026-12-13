import type { db } from "../prisma/db";
import type { PaymentsMode } from "../solana/payer";

export async function assertLedgerMode(
  client: Pick<typeof db, "orm">,
  mode: PaymentsMode,
): Promise<void> {
  const other = mode === "solana" ? "simulated" : "solana";
  const stamp = other === "solana" ? "SOLANA" : "SIMULATED";
  const [task, payout] = await Promise.all([
    client.orm.public.Task.where({ funding_mode: stamp }).first(),
    client.orm.public.Payouts.where({ mode: stamp }).first(),
  ]);
  if (task || payout) {
    throw new Error(
      `This database holds ${other} payment records. Use a separate database for PAYMENTS_MODE=${mode}.`,
    );
  }
}
