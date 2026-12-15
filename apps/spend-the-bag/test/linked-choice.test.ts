import { describe, expect, it } from "vitest";
import type { Product } from "../lib/catalog";
import { chooseInitial } from "../lib/linked-choice";

const p = (id: string, values: number[]): Product =>
  ({
    id,
    brand: id,
    kind: "gift_card",
    currency: "USD",
    options: values.map((value) => ({ value })),
  }) as unknown as Product;
const products = [p("a", [10, 25]), p("b", [50])];

describe("chooseInitial", () => {
  it("picks the first product and amount without a link", () => {
    expect(chooseInitial(products, null, "US")).toEqual({
      productId: "a",
      denomination: 10,
      notice: "",
    });
  });
  it("honours a link that is in the catalog", () => {
    const c = chooseInitial(products, { productId: "b", denomination: 50, country: "US" }, "US");
    expect(c).toEqual({ productId: "b", denomination: 50, notice: "" });
  });
  it("never swaps a missing product for the first one", () => {
    const c = chooseInitial(products, { productId: "gone", denomination: 25, country: "US" }, "US");
    expect(c.productId).toBe("");
    expect(c.denomination).toBeNull();
    expect(c.notice).toContain("isn't available");
  });
  it("never swaps a missing amount for the first one", () => {
    const c = chooseInitial(products, { productId: "a", denomination: 99, country: "US" }, "US");
    expect(c.productId).toBe("a");
    expect(c.denomination).toBeNull();
    expect(c.notice).toContain("amount");
  });
  it("treats a link for another country as unavailable", () => {
    const c = chooseInitial(products, { productId: "a", denomination: 10, country: "DE" }, "US");
    expect(c.productId).toBe("");
  });
});
