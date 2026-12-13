import { WorkerAuthProvider } from "@/contexts/WorkerAuthContext";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import Login from "@/app/(auth)/login/page";
const { useWalletMock, getWorkerNonce, workerSignup } = vi.hoisted(() => ({
  useWalletMock: vi.fn(),
  getWorkerNonce: vi.fn(),
  workerSignup: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@solana/wallet-adapter-react", () => ({ useWallet: useWalletMock }));
vi.mock("@/components/WalletButton", () => ({
  WalletMultiButton: () => <button>Select Wallet</button>,
}));
vi.mock("@/lib/api", () => ({ getWorkerNonce, workerSignup }));

it("signs the nonce and stores the token", async () => {
  const signMessage = vi.fn(async () => new Uint8Array(64).fill(7));
  useWalletMock.mockReturnValue({
    connected: true,
    publicKey: { toBase58: () => "WorkerPubKey111" },
    signMessage,
    disconnect: vi.fn(),
  });
  getWorkerNonce.mockResolvedValue("nonce-abc");
  workerSignup.mockResolvedValue({ token: "jwt-1" });
  render(
    <WorkerAuthProvider>
      <Login />
    </WorkerAuthProvider>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Sign In with Wallet" }),
  );
  await waitFor(() => expect(localStorage.getItem("dw_token")).toBe("jwt-1"));
  expect(signMessage).toHaveBeenCalledWith(
    new TextEncoder().encode("nonce-abc"),
  );
  expect(workerSignup).toHaveBeenCalledWith({
    address: "WorkerPubKey111",
    nonce: "nonce-abc",
    signature: expect.any(String),
  });
});

it("disables sign-in until a wallet is connected", () => {
  useWalletMock.mockReturnValue({
    connected: false,
    publicKey: null,
    signMessage: undefined,
    disconnect: vi.fn(),
  });
  render(
    <WorkerAuthProvider>
      <Login />
    </WorkerAuthProvider>,
  );
  expect(
    screen.getByRole("button", { name: "Sign In with Wallet" }),
  ).toBeDisabled();
});
