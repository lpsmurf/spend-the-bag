import { BagGlyph } from "./icons";
import s from "./landing.module.css";
import { WalletButton } from "./WalletButton";

export function Header() {
  return (
    <header className={s.header}>
      <div className={`${s.container} ${s.headerRow}`}>
        <a href="/" className={s.wordmark} aria-label="Spend the Bag home">
          <BagGlyph size={24} />
          <span>Spend the Bag</span>
        </a>
        <nav className={s.nav} aria-label="Sections">
          <a href="#causes">Causes</a>
          <a href="#how">How it works</a>
          <a href="#safety">Safety</a>
          <a href="#claude">Use with Claude</a>
          <a href="#faq">FAQ</a>
        </nav>
        <WalletButton compact />
      </div>
    </header>
  );
}
