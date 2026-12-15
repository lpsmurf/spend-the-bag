import { RpcError } from "@long-tail/core";
import { CoinGeckoError } from "@long-tail/core/server";

/**
 * A user-readable reason for a plan that failed upstream, or the generic fallback when the cause is
 * unknown. Only fixed text: nothing from the upstream error reaches the user.
 */
export function describePlanFailure(err: unknown): string {
  if (err instanceof RpcError) {
    if (/http_error (403|429)/.test(err.message))
      return "The Solana network node is rate-limiting this app, so your wallet could not be read. Try again in a minute.";
    return "Could not read your wallet from the Solana network right now. Try again in a minute.";
  }
  if (err instanceof CoinGeckoError) {
    return err.status === 429
      ? "The price source is rate-limiting this app. Try again in a minute."
      : "The price source is unavailable right now. Try again in a minute.";
  }
  return "Could not build a plan right now. Try again.";
}
