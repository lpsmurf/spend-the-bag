"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletButton } from "../landing/WalletButton";
import { PointsPanel } from "../PointsPanel";

export function PointsView() {
  const owner = useWallet().publicKey?.toBase58();
  return (
    <section className="holdings">
      <div className="toolbar">
        <WalletButton compact />
      </div>
      {owner ? (
        <PointsPanel owner={owner} />
      ) : (
        <p className="empty">Connect your wallet to see its points.</p>
      )}
    </section>
  );
}
