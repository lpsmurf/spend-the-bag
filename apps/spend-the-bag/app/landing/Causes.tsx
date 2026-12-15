import { charityById } from "../../lib/charities";
import { CausesCarousel } from "./CausesCarousel";
import c from "./causes.module.css";
import { FEATURED_ID, featuredView, IN_APP, OTHERS } from "./causesData";
import s from "./landing.module.css";

export function Causes() {
  const charity = charityById(FEATURED_ID);
  if (!charity) return null;
  return (
    <section id="causes" className={s.section} aria-labelledby="causes-title">
      <div className={s.container}>
        <h2 id="causes-title" className={s.h2}>
          Causes on Solana
        </h2>
        <p className={c.intro}>
          Give what your tokens are worth. These campaigns are built into the app; the rest list SOL
          on their own donation pages.
        </p>
        <CausesCarousel featured={featuredView(charity)} others={[...IN_APP, ...OTHERS]} />
      </div>
    </section>
  );
}
