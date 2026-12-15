"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useEffect, useRef } from "react";
import s from "./landing.module.css";

const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

/**
 * "Connect wallet" for the header and the hero. It opens the wallet picker; once a wallet is
 * connected from here, the page scrolls to the app. Connected, it shows the address and jumps to
 * the app. Nothing here signs: the wallet only shares its public address.
 */
export function WalletButton({ compact = false }: { compact?: boolean }) {
  const { publicKey, connecting, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const asked = useRef(false);

  useEffect(() => {
    if (publicKey && asked.current) {
      asked.current = false;
      document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [publicKey]);

  if (publicKey) {
    const a = publicKey.toBase58();
    return (
      <span className={s.walletConnected}>
        <a
          href="#app"
          className={s.btnSecondary}
          aria-label={`Connected wallet ${a}. Go to your bag`}
        >
          {short(a)}
        </a>
        {!compact && (
          <button type="button" className={s.linkButton} onClick={() => void disconnect()}>
            Disconnect
          </button>
        )}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={s.btnPrimary}
      disabled={connecting}
      onClick={() => {
        asked.current = true;
        setVisible(true);
      }}
    >
      {connecting ? "Connecting..." : "Connect wallet"}
    </button>
  );
}
