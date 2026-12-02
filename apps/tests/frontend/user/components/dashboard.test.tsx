import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import Dashboard from "@/app/(root)/dashboard/page";
const push = vi.hoisted(() => vi.fn());
const listTasks = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/api", () => ({
  listTasks,
  getPreSignedUrl: vi.fn(),
  uploadToS3: vi.fn(),
  createTask: vi.fn(),
  getTaskResults: vi.fn(),
}));
beforeEach(() => {
  listTasks.mockReset();
  listTasks.mockResolvedValue({ tasks: [] });
});
it.each(["-2", "1.5", "abc", "0", "9007199254740992"])(
  "rejects invalid task ID %s",
  (id) => {
    render(<Dashboard />);
    fireEvent.change(screen.getByPlaceholderText("Task ID"), {
      target: { value: id },
    });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeVisible();
  },
);
it("opens a valid task", () => {
  render(<Dashboard />);
  fireEvent.change(screen.getByPlaceholderText("Task ID"), {
    target: { value: "7" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(push).toHaveBeenCalledWith("/dashboard/task/7");
});
it("lists the customer's tasks as links to their results", async () => {
  listTasks.mockResolvedValue({
    tasks: [
      { id: 9, title: "Banner test", status: "ACTIVE", submissionCount: 3, maxSubmissions: 100, amount: "1000000000" },
      { id: 4, title: "Logo test", status: "COMPLETED", submissionCount: 100, maxSubmissions: 100, amount: "1000000000" },
    ],
  });
  render(<Dashboard />);
  const banner = await screen.findByRole("link", { name: /Banner test/ });
  expect(banner).toHaveAttribute("href", "/dashboard/task/9");
  expect(banner).toHaveTextContent("3 / 100 votes");
  expect(screen.getByRole("link", { name: /Logo test/ })).toHaveAttribute(
    "href",
    "/dashboard/task/4",
  );
});
it("shows an empty state when there are no tasks", async () => {
  render(<Dashboard />);
  expect(await screen.findByText("No tasks yet.")).toBeVisible();
});
it("shows a loading status while tasks load, then removes it", async () => {
  let resolve!: (v: { tasks: [] }) => void;
  listTasks.mockReturnValue(new Promise((r) => (resolve = r)));
  render(<Dashboard />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading your tasks");
  expect(screen.queryByText("No tasks yet.")).toBeNull();
  resolve({ tasks: [] });
  expect(await screen.findByText("No tasks yet.")).toBeVisible();
  expect(screen.queryByRole("status")).toBeNull();
});
it("shows an error and neither list nor empty state when loading fails", async () => {
  listTasks.mockRejectedValue(new Error("Network down"));
  render(<Dashboard />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(screen.queryByText("No tasks yet.")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
});
