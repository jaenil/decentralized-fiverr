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
  const transaction = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: wallet.publicKey,
      toPubkey: new PublicKey(treasuryAddress),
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
