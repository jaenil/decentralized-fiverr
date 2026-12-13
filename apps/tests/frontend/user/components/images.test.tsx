import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TaskResults from "@/components/TaskResults";

afterEach(() => vi.unstubAllEnvs());

const option = (image_url: string) => ({
  id: 1,
  task_id: 7,
  image_url,
  voteCount: 0,
});

it("renders the stored URL from a configured host", async () => {
  vi.stubEnv("NEXT_PUBLIC_IMAGE_HOSTS", "  cdn.example.test ");
  vi.resetModules();
  const { default: ConfiguredResults } =
    await import("@/components/TaskResults");
  const url = "https://cdn.example.test/7/a.png?version=2";
  render(<ConfiguredResults totalVotes={0} options={[option(url)]} />);
  const image = screen.getByRole("img", { name: "Option 1" });
  expect(new URL((image as HTMLImageElement).src).searchParams.get("url")).toBe(
    url,
  );
});

it.each([
  "https://evil.example/a.png",
  "http://cdn.example.test/a.png",
  "https://cdn.example.test:444/a.png",
  "https://user:password@cdn.example.test/a.png",
])("shows the fallback for unsupported URL %s", async (url) => {
  vi.stubEnv("NEXT_PUBLIC_IMAGE_HOSTS", "cdn.example.test");
  vi.resetModules();
  const { default: ConfiguredResults } =
    await import("@/components/TaskResults");
  render(<ConfiguredResults totalVotes={0} options={[option(url)]} />);
  expect(screen.getByText("Image unavailable")).toBeVisible();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

it("preserves the stored S3 URL without a client-side rewrite", async () => {
  vi.stubEnv("NEXT_PUBLIC_IMAGE_HOSTS", undefined);
  vi.stubEnv(
    "NEXT_PUBLIC_CLOUDFRONT_URL",
    "https://d3bjd59ge2rr0k.cloudfront.net",
  );
  vi.resetModules();
  const { default: ConfiguredResults } =
    await import("@/components/TaskResults");
  const url =
    "https://decentralized-fiverr-jp.s3.ap-south-1.amazonaws.com/7/a.png";
  render(<ConfiguredResults totalVotes={0} options={[option(url)]} />);
  const image = screen.getByRole("img", { name: "Option 1" });
  expect(new URL((image as HTMLImageElement).src).searchParams.get("url")).toBe(
    url,
  );
});

it("configures Next Image with literal hostnames only", async () => {
  vi.stubEnv(
    "NEXT_PUBLIC_IMAGE_HOSTS",
    " cdn.example.test,*.wild.example,https://bad.example ",
  );
  vi.resetModules();
  const { default: config } =
    await import("../../../../user-frontend/next.config");
  expect(config.images?.remotePatterns).toEqual([
    {
      protocol: "https",
      hostname: "cdn.example.test",
      port: "",
      pathname: "/**",
    },
  ]);
});

it("shows image fallback after loading fails", () => {
  render(
    <TaskResults
      totalVotes={0}
      options={[
        {
          id: 1,
          task_id: 7,
          image_url: "https://d3bjd59ge2rr0k.cloudfront.net/a.png",
          voteCount: 0,
        },
      ]}
    />,
  );
  fireEvent.error(screen.getByAltText("Option 1"));
  expect(screen.getByText("Image unavailable")).toBeVisible();
  expect(screen.getByText("Total votes: 0")).toBeVisible();
});
it("shows empty results without invalid percentages", () => {
  render(<TaskResults options={[]} totalVotes={0} />);
  expect(screen.getByText(/No thumbnail options/)).toBeVisible();
  expect(screen.getByText("Total votes: 0")).toBeVisible();
});
