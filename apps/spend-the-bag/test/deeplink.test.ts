import { describe, expect, it } from "vitest";
import { APP_URL, buildDeepLink, parseDeepLink } from "../lib/deeplink";

const parse = (url: string) => parseDeepLink(new URL(url).searchParams);

describe("deep links", () => {
  it("round-trips a donation", () => {
    const url = buildDeepLink({
      intent: "give",
      currency: "eur",
      charityId: "serbs-for-serbs-baric",
      amountUsdc: 5,
    });
    expect(url.startsWith(`${APP_URL}/?`)).toBe(true);
    expect(parse(url)).toEqual({
      intent: "give",
      currency: "EUR",
      charityId: "serbs-for-serbs-baric",
      amountUsdc: 5,
    });
  });

  it("round-trips a purchase and carries no wallet or address", () => {
    const url = buildDeepLink(
      {
        intent: "buy",
        currency: "USD",
        country: "US",
        productId: "demo-amazon-usd",
        denomination: 25,
      },
      "http://localhost:3000/",
    );
    expect(url).toBe(
      "http://localhost:3000/?intent=buy&currency=USD&country=US&product=demo-amazon-usd&denomination=25",
    );
    expect(parse(url)).toEqual({
      intent: "buy",
      currency: "USD",
      country: "US",
      productId: "demo-amazon-usd",
      denomination: 25,
    });
  });

  it("drops anything invalid: unknown charity, out-of-range amount, bad currency", () => {
    expect(
      parse("http://x/?intent=give&charity=B2PmnxdL6n3aMBdBEKq23j8m2oSGeWSuw6q2Zp2Bj4ZL&amount=5"),
    ).toBeNull();
    expect(parse("http://x/?intent=give&charity=serbs-for-serbs-baric&amount=51")).toBeNull();
    expect(parse("http://x/?intent=give&charity=serbs-for-serbs-baric&amount=0.5")).toBeNull();
    expect(parse("http://x/?intent=buy&country=USA&product=p&denomination=5")).toBeNull();
    expect(parse("http://x/?intent=buy&country=US&product=p&denomination=-1")).toBeNull();
    expect(parse("http://x/?intent=other")).toBeNull();
    expect(parse("http://x/")).toBeNull();
    expect(
      parse("http://x/?intent=give&charity=serbs-for-serbs-baric&amount=5&currency=XXX"),
    ).toEqual({
      intent: "give",
      charityId: "serbs-for-serbs-baric",
      amountUsdc: 5,
    });
  });
});
