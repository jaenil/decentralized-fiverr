"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWorkerAuth } from "@/hooks/useWorkerAuth";
import { WalletMultiButton } from "@/components/WalletButton";

export default function LoginPage() {
  const { login, loading, error, isLoggedIn } = useWorkerAuth();
  const { connected } = useWallet();
  const router = useRouter();

  useEffect(() => {
    if (isLoggedIn) router.replace("/task");
  }, [isLoggedIn, router]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-950">
      <div className="w-full max-w-md space-y-8 p-8 bg-zinc-900 rounded-2xl border border-zinc-800">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-white">
            dFiverr <span className="text-violet-400">Workers</span>
          </h1>
          <p className="text-zinc-400 mt-2 text-sm">
            Connect your wallet and sign in
          </p>
        </div>

        <div className="space-y-4">
          <div className="flex justify-center">
            <WalletMultiButton />
          </div>

          {error && (
            <p role="alert" className="text-red-400 text-sm">
              {error}
            </p>
          )}

          <button
            onClick={() => void login()}
            disabled={loading || !connected}
            className="w-full py-3 rounded-lg bg-violet-600 hover:bg-violet-500
                       disabled:opacity-50 disabled:cursor-not-allowed
                       text-white font-semibold transition"
          >
            {loading ? "Signing in…" : "Sign In with Wallet"}
          </button>
        </div>

        <p className="text-center text-zinc-600 text-xs">
          You will be asked to sign a one-time message. No funds move.
        </p>
      </div>
    </div>
  );
}
