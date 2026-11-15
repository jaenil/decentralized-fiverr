import express from "express";
import cors from "cors";
import userRouter from "./routers/users";
import workerRouter from "./routers/workers";

// Injected dependencies (payment drivers) are added by later tasks.
export interface AppDeps {}

export function createApp(overrides: Partial<AppDeps> = {}): express.Express {
  void overrides;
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
  app.use("/v1/workers", workerRouter);

  return app;
}
