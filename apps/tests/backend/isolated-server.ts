import type { TestProject } from "vitest/node";
import type { AddressInfo } from "node:net";

export default async function setup(project: TestProject) {
  if (process.env.DF_ISOLATED_TEST !== "1") {
    throw new Error(
      "Use npm run test:backend:isolated -w tests to provision a disposable database.",
    );
  }
  const { createApp } = await import("../../backend/src/app");
  const { db } = await import("../../backend/src/prisma/db");
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  project.provide(
    "apiUrl",
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  );
  return async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
    await db.close();
  };
}
