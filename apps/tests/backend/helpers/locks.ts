import { Client } from "pg";

// Isolated runner only: these open their own connections to the disposable database (DATABASE_URL).
async function connect(): Promise<Client> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (run via test:backend:isolated)");
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

/** Opens its own connection, BEGIN, SELECT 1 FROM <table> WHERE id = $1 FOR UPDATE. */
export async function holdRowLock(
  table: "Task" | "Worker",
  id: number,
): Promise<{ release(): Promise<void> }> {
  const client = await connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(`SELECT 1 FROM "${table}" WHERE id = $1 FOR UPDATE`, [id]);
    if (rowCount !== 1) throw new Error(`holdRowLock: no ${table} row with id ${id}`);
  } catch (error) {
    await client.end();
    throw error;
  }
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      try {
        await client.query("ROLLBACK");
      } finally {
        await client.end();
      }
    },
  };
}

/** Polls pg_stat_activity until `count` backends have wait_event_type = 'Lock'. Throws after timeoutMs. */
export async function waitForBlockedQueries(count: number, timeoutMs = 5000): Promise<void> {
  const client = await connect();
  try {
    const deadline = Date.now() + timeoutMs;
    let blocked = 0;
    for (;;) {
      const { rows } = await client.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      blocked = rows[0].n;
      if (blocked >= count) return;
      if (Date.now() > deadline)
        throw new Error(`waitForBlockedQueries: ${blocked} of ${count} backends blocked after ${timeoutMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    await client.end();
  }
}

export async function workerIdByAddress(address: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query('SELECT id FROM "Worker" WHERE address = $1', [address]);
    if (rows.length !== 1) throw new Error(`workerIdByAddress: no worker with address ${address}`);
    return rows[0].id;
  } finally {
    await client.end();
  }
}
