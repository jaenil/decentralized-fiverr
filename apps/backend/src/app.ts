import express from "express";
import cors from "cors";
import userRouter from "./routers/users";
import { createWorkerRouter } from "./routers/workers";
import { createPayerFromEnv, type Payer } from "./solana/payer";

export interface AppDeps {
  payer: Payer;
}

export function createApp(overrides: Partial<AppDeps> = {}): express.Express {
  const deps = { payer: overrides.payer ?? createPayerFromEnv() };
  const app = express();
  app.use(express.json());
  app.use(cors({ origin: "*" }));

  // Allow BigInt values to serialize cleanly over JSON
  app.set("json replacer", (_key: string, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.use("/v1/users", userRouter);
  app.use("/v1/workers", createWorkerRouter(deps));

  return app;
}
