import { describe, it, expect } from "vitest";
import axios from "axios";

const API_URL = process.env.API_URL || "http://localhost:3000/v1";
const ROOT = API_URL.replace(/\/v1$/, "");

describe("Health", () => {
  it("GET /health returns status ok", async () => {
    const res = await axios.get(`${ROOT}/health`, { validateStatus: () => true });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ status: "ok" });
  });
});
