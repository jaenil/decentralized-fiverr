"use client";

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  type ReactNode,
} from "react";
import type { AxiosError } from "axios";
import { lamportsToSol } from "@repo/config";
import type { PayoutRecord } from "@repo/types";
import { getBalance, listPayouts, requestPayout } from "@/lib/api";

interface BalanceState {
  pendingSol: string;
  lockedSol: string;
  paidAmount: bigint;
  loadingBalance: boolean;
  payingOut: boolean;
  canPayout: boolean;
  lastPayout: PayoutRecord | null;
  payoutMsg: string | null;
  payouts: PayoutRecord[];
  loadingPayouts: boolean;
  payoutHistoryError: string | null;
  balanceError: string | null;
  fetchBalance: () => Promise<void>;
  refreshPayouts: () => Promise<void>;
  payout: () => Promise<void>;
}

const BalanceContext = createContext<BalanceState | null>(null);
const processingMessage =
  "Payout is being confirmed. Press Withdraw again in a minute to check.";

function payoutResultMessage(payout: PayoutRecord): string {
  switch (payout.status) {
    case "PROCESSING":
      return processingMessage;
    case "DONE": {
      const amount = `Paid ${lamportsToSol(payout.amount)} SOL`;
      return payout.signature ? `${amount} · ${payout.signature}` : amount;
    }
    case "FAILED": {
      const reason = payout.failureReason ?? "Transfer failed";
      return `Payout failed: ${reason}. Your balance was restored.`;
    }
  }
}

export function BalanceProvider({ children }: { children: ReactNode }) {
  const [balance, setBalance] = useState({ pending: 0n, locked: 0n, paid: 0n });
  const [loadingBalance, setLoadingBalance] = useState(false);
  const [payingOut, setPayingOut] = useState(false);
  const [lastPayout, setLastPayout] = useState<PayoutRecord | null>(null);
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [payouts, setPayouts] = useState<PayoutRecord[]>([]);
  const [loadingPayouts, setLoadingPayouts] = useState(true);
  const [payoutHistoryError, setPayoutHistoryError] = useState<string | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);

  const requested = useRef(0);
  const historyRequest = useRef(0);
  const active = useRef(true);
  const inFlight = useRef<Promise<void> | null>(null);
  const payoutInFlight = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      requested.current += 1;
      historyRequest.current += 1;
    };
  }, []);

  const fetchBalance = useCallback((): Promise<void> => {
    requested.current += 1;
    if (inFlight.current) return inFlight.current;
    const run = async () => {
      setLoadingBalance(true);
      setBalanceError(null);
      let version: number;
      do {
        version = requested.current;
        try {
          const result = await getBalance();
          if (active.current && version === requested.current) {
            const pending = BigInt(result.pendingAmount);
            const locked = BigInt(result.lockedAmount);
            const paid = BigInt(result.paidAmount);
            if (pending < 0n || locked < 0n || paid < 0n) {
              throw new Error("Invalid balance");
            }
            setBalance({ pending, locked, paid });
            setBalanceError(null);
          }
        } catch {
          if (active.current && version === requested.current)
            setBalanceError("Could not load balance. Please refresh.");
        }
      } while (active.current && version !== requested.current);
      if (active.current) setLoadingBalance(false);
    };
    inFlight.current = run().finally(() => {
      inFlight.current = null;
    });
    return inFlight.current;
  }, []);

  const refreshPayouts = useCallback(async () => {
    const version = ++historyRequest.current;
    const isCurrent = () => active.current && version === historyRequest.current;
    setLoadingPayouts(true);
    setPayoutHistoryError(null);
    try {
      const result = await listPayouts();
      if (isCurrent()) setPayouts(result.payouts);
    } catch {
      if (isCurrent()) setPayoutHistoryError("Could not load payout history.");
    } finally {
      if (isCurrent()) setLoadingPayouts(false);
    }
  }, []);

  // Locked funds can be checked again even when there is no new pending balance.
  const canPayout =
    !payingOut && !loadingBalance && !balanceError &&
    (balance.pending > 0n || balance.locked > 0n);

  const payout = useCallback(async () => {
    if (payoutInFlight.current || !canPayout) return;
    payoutInFlight.current = true;
    setPayingOut(true);
    setLastPayout(null);
    setPayoutError(null);
    try {
      const result = await requestPayout();
      if (active.current) setLastPayout(result);
    } catch (cause) {
      const error = cause as AxiosError<{ message?: string }>;
      const message = error.response?.data?.message;
      if (active.current) {
        setPayoutError(
          error.response?.status === 409 &&
            message === "A payout is already in progress"
            ? processingMessage
            : message ?? "Payout failed. Please try again.",
        );
      }
    } finally {
      // A failed request may still have reached the server. Check the current state.
      if (active.current) {
        void refreshPayouts();
        await fetchBalance();
      }
      payoutInFlight.current = false;
      if (active.current) setPayingOut(false);
    }
  }, [canPayout, fetchBalance, refreshPayouts]);

  return (
    <BalanceContext.Provider
      value={{
        pendingSol: lamportsToSol(balance.pending),
        lockedSol: lamportsToSol(balance.locked),
        paidAmount: balance.paid,
        loadingBalance,
        payingOut,
        canPayout,
        lastPayout,
        payoutMsg:
          payoutError ?? (lastPayout ? payoutResultMessage(lastPayout) : null),
        payouts,
        loadingPayouts,
        payoutHistoryError,
        balanceError,
        fetchBalance,
        refreshPayouts,
        payout,
      }}
    >
      {children}
    </BalanceContext.Provider>
  );
}

export function useBalance(): BalanceState {
  const ctx = useContext(BalanceContext);
  if (!ctx) throw new Error("useBalance must be used inside <BalanceProvider>");
  return ctx;
}
