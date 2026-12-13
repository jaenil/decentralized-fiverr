import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TaskCard from "@/components/TaskCard";

const s3 = "https://decentralized-fiverr-jp.s3.ap-south-1.amazonaws.com";
const cdn = "d3bjd59ge2rr0k.cloudfront.net";

afterEach(() => vi.unstubAllEnvs());
const task = (url: string) => ({
  id: 7,
  title: "Choose",
  user_id: 1,
  amount: "1000000000",
  options: [{ id: 11, task_id: 7, image_url: url }],
});
it("renders an image from a configured host and rejects an unlisted host", async () => {
  vi.stubEnv(
    "NEXT_PUBLIC_IMAGE_HOSTS",
    " bucket.example.test , CDN.example.test ",
  );
  vi.resetModules();
  const { default: TaskImage } = await import("@/components/TaskImage");
  const imageUrl = "https://cdn.example.test/7/a.png";
  const { rerender } = render(<TaskImage url={imageUrl} optionId={11} />);
  expect(
    screen.getByRole("img", { name: "Option 11" }).getAttribute("src"),
  ).toContain(encodeURIComponent(imageUrl));

  rerender(<TaskImage url="https://evil.example/a.png" optionId={11} />);
  expect(screen.getByText("Image unavailable")).toBeVisible();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

it("configures Next Image with literal hostnames only", async () => {
  vi.stubEnv(
    "NEXT_PUBLIC_IMAGE_HOSTS",
    " cdn.example.test,*.wild.example,https://bad.example ",
  );
  vi.resetModules();
  const { taskImagePatterns } = await import("@/lib/task-images");
  expect(taskImagePatterns).toEqual([
    {
      protocol: "https",
      hostname: "cdn.example.test",
      port: "",
      pathname: "/**",
    },
  ]);
});

it.each([
  [undefined, `${s3}/1/old/image.jpg?versionId=1`],
  [cdn, `https://${cdn}/1/old/image.jpg`],
])(
  "displays an old S3 URL using the configured legacy CDN %s",
  async (legacyHost, expectedUrl) => {
    vi.stubEnv("NEXT_PUBLIC_IMAGE_HOSTS", undefined);
    vi.stubEnv("NEXT_PUBLIC_CDN_HOSTNAME", legacyHost);
    vi.resetModules();
    const { default: TaskImage } = await import("@/components/TaskImage");
    render(
      <TaskImage url={`${s3}/1/old/image.jpg?versionId=1`} optionId={11} />,
    );
    const image = screen.getByRole("img", { name: "Option 11" });
    expect(image.getAttribute("src")).toContain(
      encodeURIComponent(expectedUrl),
    );
  },
);
it.each([
  "https://example.com/thumb1.jpg",
  "//example.com/image.jpg",
  `http://${cdn}/image.jpg`,
  `https://${cdn}:444/image.jpg`,
  `https://user:password@${cdn}/image.jpg`,
  "javascript:alert(1)",
  "",
])("does not crash on unsupported image URL %s", (url) => {
  render(<TaskCard task={task(url)} submitting={false} onVote={() => {}} />);
  expect(screen.getByText("Image unavailable")).toBeVisible();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});
it("falls back on image load failure and resets for a new image", () => {
  const { rerender } = render(
    <TaskCard
      task={task(`https://${cdn}/missing.jpg`)}
      submitting={false}
      onVote={() => {}}
    />,
  );
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByText("Image unavailable")).toBeVisible();
  rerender(
    <TaskCard
      task={task(`https://${cdn}/new.jpg`)}
      submitting={false}
      onVote={() => {}}
    />,
  );
  expect(screen.getByRole("img")).toBeVisible();
});
