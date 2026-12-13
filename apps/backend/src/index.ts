import { createApp } from "./app";

import { db } from "./prisma/db";
import { assertLedgerMode } from "./services/ledger";
import { createPayerFromEnv } from "./solana/payer";

const payer = createPayerFromEnv();
await assertLedgerMode(db, payer.mode);
const port = Number(process.env.PORT ?? 3000);
createApp({ payer }).listen(port, () => console.log(`backend listening on ${port}`));
