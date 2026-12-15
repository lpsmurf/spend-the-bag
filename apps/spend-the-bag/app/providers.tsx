"use client";

import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import type { ReactNode } from "react";
import "@solana/wallet-adapter-react-ui/styles.css";

// Wallets that follow the Wallet Standard (Phantom, Solflare, Backpack, ...) are detected
// automatically, so no adapter list is needed. Reads go through our server; this endpoint is
// used only by the wallet for sending signed transactions.
const ENDPOINT = "https://api.mainnet-beta.solana.com";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ConnectionProvider endpoint={ENDPOINT}>
      <WalletProvider wallets={[]} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
