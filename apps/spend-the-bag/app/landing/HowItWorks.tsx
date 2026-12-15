import s from "./landing.module.css";

const STEPS = [
  {
    title: "Check your bag",
    text: "Connect your wallet, or try the sample wallet. Every token is valued and labelled.",
  },
  {
    title: "Pick a card or a cause",
    text: "Choose a gift card, a phone top-up, an eSIM or a listed charity. The app plans which tokens to sell with a live Jupiter quote.",
  },
  {
    title: "Approve in your wallet",
    text: "You approve one or two transactions. The card code shows on screen and by email. Donations get an on-chain memo.",
  },
];

export function HowItWorks() {
  return (
    <section id="how" className={`${s.section} ${s.band}`} aria-labelledby="how-title">
      <div className={s.container}>
        <h2 id="how-title" className={s.h2}>
          How it works
        </h2>
        <ol className={`${s.grid3} ${s.plain}`}>
          {STEPS.map((step, i) => (
            <li key={step.title} className={s.card}>
              <span className={s.stepNo}>{String(i + 1).padStart(2, "0")}</span>
              <h3 className={s.h3}>{step.title}</h3>
              <p className={s.cardText}>{step.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
