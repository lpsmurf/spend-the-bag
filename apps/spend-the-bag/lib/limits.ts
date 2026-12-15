/** Browser-safe limits: no imports, no env access, so client components can import them. */

/** Client-side cap per order, as the vendor's own agent skills suggest. */
export const MAX_ORDER_USDC = 50;

/** Most swap legs a plan may carry: each is a separate wallet signature at /api/swap. */
export const MAX_LEGS = 6;
