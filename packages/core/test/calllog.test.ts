import { describe, expect, it } from "vitest";
import { CallLog } from "../src/calllog";
import { derive, figure } from "../src/figure";

const entry = (endpoint: string) => ({
  source: "coingecko" as const,
  endpoint,
  params: {},
  requestedAt: "2026-12-12T20:00:00.000Z",
  respondedAt: "2026-12-12T20:00:01.000Z",
  status: 200,
  cacheHit: false,
});

describe("CallLog ids", () => {
  it("are unique across logs", () => {
    const a = new CallLog().add(entry("/simple/price"));
    const b = new CallLog().add(entry("/exchange_rates"));
    expect(a.id).not.toBe(b.id);
  });

  it("keep every source when a figure combines calls from two logs", () => {
    const price = figure(2, "USD", [CallLog.ref(new CallLog().add(entry("/simple/price")))]);
    const rate = figure(0.9, "EUR", [CallLog.ref(new CallLog().add(entry("/exchange_rates")))]);
    const eur = derive([price, rate], 1.8, "EUR");
    expect(eur.sources.map((s) => s.endpoint).sort()).toEqual(["/exchange_rates", "/simple/price"]);
  });

  it("refuses secret-looking parameters", () => {
    expect(() => new CallLog().add({ ...entry("/x"), params: { api_key: "x" } })).toThrow();
  });
});

describe("CallLog secret check", () => {
  const base = { source: "coingecko" as const, endpoint: "/x", requestedAt: "t", cacheHit: false };

  it.each(["apiKey", "x_cg_pro_api_key", "token", "access_token", "privateKey", "secret"])(
    "refuses parameter %s",
    (name) => {
      expect(() => new CallLog().add({ ...base, params: { [name]: "v" } })).toThrow(/secrets/);
    },
  );

  it("allows public keys and addresses", () => {
    expect(() =>
      new CallLog().add({ ...base, params: { userPublicKey: "v", addresses: "a,b", owner: "o" } }),
    ).not.toThrow();
  });
});
