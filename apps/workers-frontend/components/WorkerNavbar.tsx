"use client";

import Link from "next/link";
import { lamportsToSol } from "@repo/config";
import { useRouter } from "next/navigation";
import { useWorkerAuth } from "@/hooks/useWorkerAuth";
import { useBalance } from "@/contexts/BalanceContext";

export default function WorkerNavbar() {
  const { logout } = useWorkerAuth();
  const { pendingSol, paidAmount, balanceError } = useBalance();
  const router = useRouter();

  const handleLogout = () => {
    logout();
    router.replace("/login");
  };

  return (
    <nav className="border-b border-zinc-800 px-6 py-4 flex items-center justify-between">
      <Link href="/task" className="text-lg font-bold text-white">
        dFiverr{" "}
        <span className="text-violet-400 text-sm font-normal">Worker</span>
      </Link>
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
        <span className="text-sm text-zinc-400">
          Pending:{" "}
          {balanceError ? (
            <span className="text-red-400 text-xs" title={balanceError}>⚠ error</span>
          ) : (
            <span className="text-violet-300 font-semibold">{pendingSol} SOL</span>
          )}
        </span>
        <span className="text-sm text-zinc-400">
          Paid:{" "}
          <span className="font-semibold text-zinc-200">
            {balanceError ? "Unavailable" : `${lamportsToSol(paidAmount)} SOL`}
          </span>
        </span>
        <button
          onClick={handleLogout}
          className="text-sm text-zinc-400 hover:text-white transition"
        >
          Disconnect
        </button>
      </div>
    </nav>
  );
}
