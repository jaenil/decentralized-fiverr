import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import CreateTaskPage from "@/app/(root)/dashboard/create/page";

const { api, payTaskBudget, push, wallet, connection } = vi.hoisted(() => ({
  api: {
    getConfig: vi.fn(),
    getPreSignedUrl: vi.fn(),
    uploadToS3: vi.fn(),
    createTask: vi.fn(),
  },
  payTaskBudget: vi.fn(),
  push: vi.fn(),
  wallet: {
    publicKey: { toBase58: () => "Wallet111" },
    sendTransaction: vi.fn(),
    connected: true,
  },
  connection: {},
}));
vi.mock("@/lib/api", () => api);
vi.mock("@/lib/funding", () => ({ payTaskBudget }));
vi.mock("@solana/wallet-adapter-react", () => ({
  useWallet: () => wallet,
  useConnection: () => ({ connection }),
}));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const pendingTask = {
  address: "Wallet111",
  signature: "saved-signature",
  title: "Choose an image",
  imageUrls: ["https://uploads.example/a.png", "https://uploads.example/b.png"],
  maxSubmissions: 25,
  totalBudgetSol: 0.5,
};
const storedDraft = () =>
  JSON.parse(localStorage.getItem("df_pending_task") ?? "null");

function seedDraft(overrides = {}) {
  localStorage.setItem(
    "df_pending_task",
    JSON.stringify({ ...pendingTask, ...overrides }),
  );
}

async function fillForm() {
  await screen.findByRole("button", { name: "Pay 1 SOL & create task" });
  fireEvent.change(screen.getByLabelText("Title (optional)"), {
    target: { value: pendingTask.title },
  });
  fireEvent.change(screen.getByLabelText("Budget (SOL)"), {
    target: { value: "0.5" },
  });
  fireEvent.change(screen.getByLabelText("Number of votes"), {
    target: { value: "25" },
  });
  fireEvent.change(screen.getByLabelText("Thumbnail options"), {
    target: {
      files: ["a.png", "b.png"].map(
        (name) => new File(["image"], name, { type: "image/png" }),
      ),
    },
  });
  return screen.getByRole("button", { name: "Pay 0.5 SOL & create task" });
}

beforeEach(() => {
  localStorage.setItem("df_address", pendingTask.address);
  localStorage.setItem("df_token", "test-token");
  Object.defineProperties(URL, {
    createObjectURL: {
      configurable: true,
      value: vi.fn(() => "blob:preview"),
    },
    revokeObjectURL: { configurable: true, value: vi.fn() },
  });
  api.getConfig.mockResolvedValue({
    paymentsMode: "solana",
    treasuryAddress: "Treasury111",
  });
  api.uploadToS3.mockResolvedValue(undefined);
  api.getPreSignedUrl.mockReset();
  api.getPreSignedUrl
    .mockResolvedValueOnce({
      url: "https://signer.example/7/a.png?signature=test",
      key: "7/a.png",
      publicUrl: pendingTask.imageUrls[0],
    })
    .mockResolvedValueOnce({
      url: "https://signer.example/7/b.png?signature=test",
      key: "7/b.png",
      publicUrl: pendingTask.imageUrls[1],
    });
  api.createTask
    .mockReset()
    .mockResolvedValue({ id: 9, alreadyCreated: false });
  payTaskBudget.mockReset().mockImplementation(async ({ onSignature }) => {
    onSignature("sig-1");
    return "sig-1";
  });
});

it("uploads the images, pays the budget once, then creates with the saved signature", async () => {
  let confirm!: () => void;
  const confirmation = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  payTaskBudget.mockImplementation(async ({ onSignature }) => {
    expect(api.uploadToS3).toHaveBeenCalledTimes(2);
    onSignature("sig-1");
    expect(storedDraft()).toEqual({ ...pendingTask, signature: "sig-1" });
    await confirmation;
    return "sig-1";
  });
  render(<CreateTaskPage />);
  const pay = await fillForm();
  expect(screen.queryByLabelText("Solana Transaction Signature")).toBeNull();
  fireEvent.click(pay);
  fireEvent.click(pay);
  await waitFor(() => expect(payTaskBudget).toHaveBeenCalledTimes(1));
  expect(payTaskBudget).toHaveBeenCalledWith(
    expect.objectContaining({
      treasuryAddress: "Treasury111",
      lamports: 500000000n,
    }),
  );
  expect(api.createTask).not.toHaveBeenCalled();
  confirm();
  await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard/task/9"));
  expect(api.createTask).toHaveBeenCalledWith(
    expect.objectContaining({ signature: "sig-1", totalBudgetSol: 0.5 }),
    expect.any(AbortSignal),
  );
  expect(storedDraft()).toBeNull();
});

it("keeps a draft after creation fails and reuses its signature after remounting", async () => {
  api.createTask.mockRejectedValueOnce(new Error("Network Error"));
  const first = render(<CreateTaskPage />);
  fireEvent.click(await fillForm());
  expect(await screen.findByRole("alert")).toHaveTextContent("Network Error");
  expect(storedDraft()).toMatchObject({ signature: "sig-1" });
  first.unmount();
  render(<CreateTaskPage />);
  expect(
    await screen.findByText("You paid for a task that was not created."),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Finish creating it" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard/task/9"));
  expect(payTaskBudget).toHaveBeenCalledTimes(1);
  expect(api.uploadToS3).toHaveBeenCalledTimes(2);
  expect(api.createTask).toHaveBeenLastCalledWith(
    expect.objectContaining({ signature: "sig-1" }),
    expect.any(AbortSignal),
  );
  expect(storedDraft()).toBeNull();
});

it("keeps a draft when confirmation fails after the signature is known", async () => {
  payTaskBudget.mockImplementation(async ({ onSignature }) => {
    onSignature("sig-3");
    throw new Error("confirmation timeout");
  });
  render(<CreateTaskPage />);
  fireEvent.click(await fillForm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "confirmation timeout",
  );
  expect(storedDraft()).toMatchObject({ signature: "sig-3" });
  expect(
    screen.getByRole("button", { name: "Finish creating it" }),
  ).toBeEnabled();
  expect(api.createTask).not.toHaveBeenCalled();
});

it("opens the existing task when a create response was lost", async () => {
  seedDraft();
  api.createTask.mockResolvedValue({ id: 11, alreadyCreated: true });
  render(<CreateTaskPage />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Finish creating it" }),
  );
  await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard/task/11"));
  expect(api.createTask).toHaveBeenCalledWith(
    expect.objectContaining({
      signature: pendingTask.signature,
      title: pendingTask.title,
      totalBudgetSol: pendingTask.totalBudgetSol,
      maxSubmissions: pendingTask.maxSubmissions,
      options: pendingTask.imageUrls.map((imageUrl) => ({ imageUrl })),
    }),
    expect.any(AbortSignal),
  );
  expect(payTaskBudget).not.toHaveBeenCalled();
  expect(storedDraft()).toBeNull();
});

it("retains an unconfirmed draft after a 402 and gives the option to discard it", async () => {
  seedDraft();
  api.createTask.mockRejectedValue({
    isAxiosError: true,
    response: {
      status: 402,
      data: { message: "Payment has not been confirmed." },
    },
  });
  render(<CreateTaskPage />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Finish creating it" }),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Payment has not been confirmed.");
  expect(alert).toHaveTextContent(
    "If the payment never went through, discard and start again.",
  );
  expect(storedDraft()).toEqual(pendingTask);
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(
    await screen.findByRole("button", { name: "Pay 1 SOL & create task" }),
  ).toBeVisible();
  expect(payTaskBudget).not.toHaveBeenCalled();
  expect(storedDraft()).toBeNull();
});

it.each([
  { address: "OtherWallet" },
  { totalBudgetSol: 100.1 },
  { imageUrls: ["invalid"] },
])(
  "ignores pending drafts with invalid or mismatched data %j",
  async (overrides) => {
    seedDraft(overrides);
    render(<CreateTaskPage />);
    expect(
      await screen.findByRole("button", { name: "Pay 1 SOL & create task" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Finish creating it" }),
    ).toBeNull();
  },
);

it("blocks wallet payment when recovery storage is unavailable", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("No storage", "QuotaExceededError");
  });
  render(<CreateTaskPage />);
  fireEvent.click(await fillForm());
  expect(await screen.findByRole("alert")).toHaveTextContent(/save/i);
  expect(payTaskBudget).not.toHaveBeenCalled();
});

it("saves the draft for the original wallet if the session changes during payment", async () => {
  let send!: () => void;
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  payTaskBudget.mockImplementation(async ({ onSignature }) => {
    await sent;
    onSignature("sig-4");
    return "sig-4";
  });
  render(<CreateTaskPage />);
  fireEvent.click(await fillForm());
  await waitFor(() => expect(payTaskBudget).toHaveBeenCalledTimes(1));
  localStorage.setItem("df_address", "OtherWallet");
  localStorage.setItem("df_token", "other-token");
  send();
  await waitFor(() =>
    expect(storedDraft()).toMatchObject({
      address: pendingTask.address,
      signature: "sig-4",
    }),
  );
  expect(api.createTask).not.toHaveBeenCalled();
});

it("can finish creating with a known signature when disk storage fails after payment", async () => {
  const setItem = Storage.prototype.setItem;
  payTaskBudget.mockImplementation(async ({ onSignature }) => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === "df_pending_task")
        throw new DOMException("Storage quota", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    onSignature("sig-storage-error");
    return "sig-storage-error";
  });
  render(<CreateTaskPage />);
  fireEvent.click(await fillForm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "sig-storage-error",
  );
  expect(storedDraft()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Finish creating it" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard/task/9"));
  expect(api.createTask).toHaveBeenCalledWith(
    expect.objectContaining({ signature: "sig-storage-error" }),
    expect.any(AbortSignal),
  );
  expect(payTaskBudget).toHaveBeenCalledTimes(1);
});

it.each([
  { description: "allows a task at the API limit", overage: 0 },
  {
    description: "rejects a task one byte over the API limit before payment",
    overage: 1,
  },
])("$description", async ({ overage }) => {
  const payloadWithoutTitle = {
    title: "",
    signature: "1".repeat(88),
    maxSubmissions: pendingTask.maxSubmissions,
    totalBudgetSol: pendingTask.totalBudgetSol,
    options: pendingTask.imageUrls.map((imageUrl) => ({ imageUrl })),
  };
  const titleBytes =
    100 * 1024 + overage - JSON.stringify(payloadWithoutTitle).length;
  const title =
    "🎨".repeat(Math.floor(titleBytes / 4)) + "x".repeat(titleBytes % 4);

  render(<CreateTaskPage />);
  const pay = await fillForm();
  fireEvent.change(screen.getByLabelText("Title (optional)"), {
    target: { value: title },
  });
  fireEvent.click(pay);

  if (overage) {
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /shorten the title/i,
    );
    expect(payTaskBudget).not.toHaveBeenCalled();
    expect(api.createTask).not.toHaveBeenCalled();
    expect(storedDraft()).toBeNull();
  } else {
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard/task/9"));
    expect(payTaskBudget).toHaveBeenCalledOnce();
  }
});
