"use client";
import { WorkerAuthProvider } from "@/contexts/WorkerAuthContext";
import React, { useMemo, useCallback } from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { WalletAdapterNetwork, WalletError } from "@solana/wallet-adapter-base";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { clusterApiUrl } from "@solana/web3.js";

import "@solana/wallet-adapter-react-ui/styles.css";

export default function Providers({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const network = WalletAdapterNetwork.Devnet;
  const endpoint = useMemo(() => clusterApiUrl(network), [network]);
  // Standard wallets (Phantom, Solflare, etc.) are auto-detected by Wallet Standard
  const wallets = useMemo(() => [], []);

  const onError = useCallback((error: WalletError) => {
    // Ignore intentional user cancellations to prevent noisy console/terminal errors
    if (
      error.name === "WalletConnectionError" ||
      error.name === "WalletWindowClosedError" ||
      error.message?.includes("User rejected the request")
    ) {
      return;
    }
    console.error("Wallet error:", error);
  }, []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} onError={onError} autoConnect>
        <WalletModalProvider>
          <WorkerAuthProvider>{children}</WorkerAuthProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
