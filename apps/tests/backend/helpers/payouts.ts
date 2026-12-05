import { expect } from "vitest";
import { signupUser, signupWorker } from "./auth";
import { API_URL, headers, http, task } from "./tasks";

export async function workerWithOneVote() {
  const user = await signupUser();
  const worker = await signupWorker();
  const input = await task(user.token);
  const vote = await http.post(`${API_URL}/workers/submission`, input, { headers: headers(worker.token) });
  expect(vote.status).toBe(200);
  return { user, worker };
}

export function payout(token: string, simulate?: string, api = API_URL) {
  return http.post(
    `${api}/workers/payout`,
    {},
    {
      headers: { ...headers(token), ...(simulate ? { "x-simulate-payout": simulate } : {}) },
    },
  );
}

export async function balance(token: string) {
  const response = await http.get(`${API_URL}/workers/balance`, { headers: headers(token) });
  expect(response.status).toBe(200);
  return response.data;
}

export async function history(token: string) {
  const response = await http.get(`${API_URL}/workers/payouts`, { headers: headers(token) });
  expect(response.status).toBe(200);
  return response.data.payouts;
}
