import type { WalletAdapterProps } from "@solana/wallet-adapter-base";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";

export async function payTaskBudget(input: {
  connection: Connection;
  wallet: {
    publicKey: PublicKey;
    sendTransaction: WalletAdapterProps["sendTransaction"];
  };
  treasuryAddress: string;
  lamports: bigint;
  onSignature: (signature: string) => void;
}): Promise<string> {
  const { connection, wallet, treasuryAddress, lamports, onSignature } = input;
  const treasury = new PublicKey(treasuryAddress);
  if (wallet.publicKey.equals(treasury)) {
    throw new Error(
      "Use a wallet other than the treasury to pay for this task.",
    );
  }
  const transaction = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: wallet.publicKey,
      toPubkey: treasury,
      lamports,
    }),
  );
  const signature = await wallet.sendTransaction(transaction, connection);
  onSignature(signature);

  const confirmation = await connection.confirmTransaction(
    signature,
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error("The wallet payment failed to confirm.");
  }
  return signature;
}
