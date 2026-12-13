"use client";

import { useEffect } from "react";
import { lamportsToSol } from "@repo/config";
import { useBalance } from "@/contexts/BalanceContext";

export default function PayoutHistory() {
  const { payouts, loadingPayouts, payoutHistoryError, refreshPayouts } = useBalance();

  useEffect(() => {
    void refreshPayouts();
  }, [refreshPayouts]);

  return (
    <section
      aria-labelledby="payout-history-heading"
      aria-busy={loadingPayouts}
      className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-6"
    >
      <h2 id="payout-history-heading" className="text-lg font-semibold text-white">
        Payout history
      </h2>
      {payoutHistoryError && (
        <div className="text-sm">
          <p role="alert" className="text-red-400">{payoutHistoryError}</p>
          <button onClick={() => void refreshPayouts()} className="mt-2 underline">
            Refresh payout history
          </button>
        </div>
      )}
      {payouts.length > 0 ? (
        <ul className="divide-y divide-zinc-800 text-sm text-zinc-300">
          {payouts.map((payout) => (
            <li key={payout.id} className="py-3">
              {payout.status} · {lamportsToSol(payout.amount)} SOL
            </li>
          ))}
        </ul>
      ) : !payoutHistoryError && (
        <p className="text-sm text-zinc-400">
          {loadingPayouts ? "Loading payout history…" : "No payouts yet."}
        </p>
      )}
    </section>
  );
}
