import type { Product } from "./catalog";

export interface LinkedWant {
  productId: string;
  denomination: number;
  country: string;
}

export interface Choice {
  productId: string;
  denomination: number | null;
  /** Set when a linked choice is not in the catalog: the user must pick explicitly. */
  notice: string;
}

/**
 * The first selection once a catalog arrives. Without a link it is the first product and amount.
 * With a link, a product or amount that is gone is never swapped for an alternative: nothing is
 * selected and a notice asks the user to choose.
 */
export function chooseInitial(
  products: Product[],
  want: LinkedWant | null,
  country: string,
): Choice {
  const first = products[0];
  if (!want)
    return {
      productId: first?.id ?? "",
      denomination: first?.options[0]?.value ?? null,
      notice: "",
    };
  const product =
    want.country === country ? products.find((p) => p.id === want.productId) : undefined;
  if (!product)
    return {
      productId: "",
      denomination: null,
      notice: "That product isn't available. Choose one below.",
    };
  const option = product.options.find((o) => o.value === want.denomination);
  if (!option)
    return {
      productId: product.id,
      denomination: null,
      notice: "That amount isn't available for this product. Choose an amount below.",
    };
  return { productId: product.id, denomination: option.value, notice: "" };
}
