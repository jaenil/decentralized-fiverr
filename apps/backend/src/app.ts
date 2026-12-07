import express from "express";
import cors from "cors";
import { createUserRouter } from "./routers/users";
import { createWorkerRouter } from "./routers/workers";
import { createPayerFromEnv, type Payer } from "./solana/payer";

import { createFundingVerifier, type FundingVerifier } from "./solana/funding";
import type { AppConfigResponse } from "@repo/types";

export interface AppDeps {
  fundingVerifier: FundingVerifier;
  payer: Payer;
}

export function createApp(overrides: Partial<AppDeps> = {}): express.Express {
  const payer = overrides.payer ?? createPayerFromEnv();
  const deps = { payer, fundingVerifier: overrides.fundingVerifier ?? createFundingVerifier(payer) };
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
  app.get("/v1/config", (_req, res) => {
    res.json({ paymentsMode: payer.mode, treasuryAddress: payer.mode === "solana" ? payer.address : null } satisfies AppConfigResponse);
  });
  app.use("/v1/users", createUserRouter(deps));
  app.use("/v1/workers", createWorkerRouter(deps));

  return app;
}
