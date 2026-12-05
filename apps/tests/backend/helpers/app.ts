import type { AddressInfo } from "node:net";
import type { AppDeps } from "../../../backend/src/app";

export async function startApp(overrides: Partial<AppDeps> = {}) {
  if (process.env.DF_ISOLATED_TEST !== "1") throw new Error("startApp requires the isolated runner");
  const { createApp } = await import("../../../backend/src/app");
  const server = createApp(overrides).listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return {
    apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
