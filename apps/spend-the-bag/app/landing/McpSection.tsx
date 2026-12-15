import { McpTabs } from "./McpTabs";
import { MCP_EXAMPLE, MCP_STEPS, MCP_TABS, MCP_TOOLS } from "./mcp";
import s from "./mcp.module.css";

export function McpSection() {
  return (
    <section id="claude" className={s.section} aria-labelledby="claude-title">
      <div className={s.inner}>
        <h2 id="claude-title" className={s.h2}>
          Use it from Claude
        </h2>
        <p className={s.lead}>
          Claude prepares, you sign. The MCP server checks a wallet, plans a purchase or a donation
          and hands you a link to the app with the plan filled in. It never holds a key, signs or
          broadcasts anything.
        </p>

        <ol className={s.steps}>
          {MCP_STEPS.map((step, i) => (
            <li key={step} className={s.step}>
              <span className={s.stepNo}>{String(i + 1).padStart(2, "0")}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <p className={s.note}>
          The server runs on your machine from a clone of the repo and needs a CoinGecko Pro key.
          Replace /path/to/long-tail with where you cloned it.
        </p>

        <McpTabs tabs={MCP_TABS} />

        <h3 className={s.h3}>Tools</h3>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th scope="col">Tool</th>
                <th scope="col">Arguments</th>
                <th scope="col">What it does</th>
              </tr>
            </thead>
            <tbody>
              {MCP_TOOLS.map((t) => (
                <tr key={t.name}>
                  <th scope="row">
                    <code>{t.name}</code>
                  </th>
                  <td>
                    <code>{t.args}</code>
                  </td>
                  <td>{t.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={s.note}>
          Every amount carries the CoinGecko, Jupiter or RPC call it came from, like the app. A
          prepare link has no wallet, address or recipient in it. You connect your own wallet and
          review the plan again before you approve.
        </p>

        <h3 className={s.h3}>Example</h3>
        <p className={s.note}>
          An illustration with a made-up wallet and made-up figures. Real answers carry the call
          each number came from.
        </p>
        <ul className={s.chat} aria-label="Example conversation">
          {MCP_EXAMPLE.map((m, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: static list, order is the content
              key={i}
              className={m.who === "You" ? s.msgYou : s.msgClaude}
            >
              <span className={s.who}>{m.who}</span>
              {m.tools ? <span className={s.toolsUsed}>{m.tools.join(", ")}</span> : null}
              <p className={s.msgText}>{m.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
