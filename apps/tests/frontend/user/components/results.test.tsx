import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import TaskResults from "@/components/TaskResults";
vi.mock("next/image", () => ({ default: () => null }));
it("shows vote distribution and zero-vote totals", () => {
  render(
    <TaskResults
      totalVotes={2}
      options={[
        { id: 1, task_id: 7, image_url: "", voteCount: 2 },
        { id: 2, task_id: 7, image_url: "", voteCount: 0 },
      ]}
    />,
  );
  expect(screen.getByText("100% (2 votes)")).toBeVisible();
  expect(screen.getByText("0% (0 votes)")).toBeVisible();
  expect(screen.getByText("Total votes: 2")).toBeVisible();
});
