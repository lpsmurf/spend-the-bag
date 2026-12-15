import s from "./faq.module.css";
import { FAQ } from "./faqData";

const jsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((f) => ({
    "@type": "Question",
    name: f.q,
    acceptedAnswer: { "@type": "Answer", text: f.a },
  })),
}).replace(/</g, "\\u003c");

export function Faq() {
  return (
    <section id="faq" className={s.section} aria-labelledby="faq-title">
      <div className={s.inner}>
        <h2 id="faq-title" className={s.h2}>
          Questions
        </h2>
        <div className={s.list}>
          {FAQ.map((f) => (
            <details key={f.id} id={f.id} className={s.item}>
              <summary className={s.summary}>
                <span className={s.q}>{f.q}</span>
                <span className={s.icon} aria-hidden="true" />
              </summary>
              <div className={s.answer}>
                <p>{f.a}</p>
                {f.links?.length ? (
                  <p className={s.links}>
                    {f.links.map((l) => (
                      <a key={l.href} href={l.href}>
                        {l.label}
                      </a>
                    ))}
                  </p>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      </div>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: JSON.stringify output with < escaped, built from static data */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
    </section>
  );
}
