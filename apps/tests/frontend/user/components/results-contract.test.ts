import { expect, it } from "vitest";
import type { TaskResultsResponse } from "@repo/types";
import { apiClient, getTaskResults } from "@/lib/api";
it("returns the server results body unchanged", async () => {
  const body: TaskResultsResponse = {
    taskId: 7,
    title: "Pick one",
    status: "ACTIVE",
    submissionCount: 2,
    maxSubmissions: 100,
    amount: "1000000000",
    totalVotes: 2,
    options: [{ id: 1, task_id: 7, image_url: "", voteCount: 2 }],
  };
  const original = apiClient.defaults.adapter;
  apiClient.defaults.adapter = async (config) => ({
    status: 200,
    statusText: "OK",
    headers: {},
    config,
    data: body,
  });
  try {
    expect(await getTaskResults(7)).toEqual(body);
  } finally {
    apiClient.defaults.adapter = original;
  }
});
