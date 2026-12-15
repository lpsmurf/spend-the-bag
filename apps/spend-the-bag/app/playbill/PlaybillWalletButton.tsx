"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useEffect, useRef } from "react";
import p from "./playbill.module.css";

const short = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

export function PlaybillWalletButton({ compact = false }: { compact?: boolean }) {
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
      <span className={p.walletConnected}>
        <a
          href="#app"
          className={`${p.btnSecondary} ${compact ? p.btnCompact : ""}`}
          aria-label={`Connected wallet ${a}. Go to your bag`}
        >
          {short(a)}
        </a>
        {!compact && (
          <button type="button" className={p.linkButton} onClick={() => void disconnect()}>
            Disconnect
          </button>
        )}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={`${p.ticketBtn} ${compact ? p.btnCompact : ""}`}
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
