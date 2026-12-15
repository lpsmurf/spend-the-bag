import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Seals a Cryptorefills order token into a gift card receipt's memo, so the server can later look
 * the order up and confirm it was paid before awarding DUST points. AES-256-GCM under
 * `GIFT_RECEIPT_KEY` (base64 of 32 random bytes, server-side only). The additional data binds the
 * blob to the paying wallet, the order and the exact payment message: copied into any other
 * receipt, it no longer opens. Output: base64url(iv 12 || ciphertext || tag 16).
 */

type Env = Record<string, string | undefined>;

export interface SealContext {
  wallet: string;
  orderId: string;
  /** Hash of the payment's message bytes (lib/ledger.ts messageHash). */
  paymentHash: string;
}

/** The 32-byte key, or null when `GIFT_RECEIPT_KEY` is missing or not base64 of 32 bytes. */
export function giftReceiptKey(env: Env): Buffer | null {
  const v = env.GIFT_RECEIPT_KEY?.trim();
  if (!v || !/^[A-Za-z0-9+/]{43}=?$/.test(v)) return null;
  const key = Buffer.from(v, "base64");
  return key.length === 32 ? key : null;
}

const aad = (c: SealContext) => Buffer.from(`${c.wallet}|${c.orderId}|${c.paymentHash}`, "utf8");

export function sealOrderToken(key: Buffer, token: string, ctx: SealContext): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(ctx));
  const ct = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, ct, cipher.getAuthTag()]).toString("base64url");
}

/** The order token, or null when the blob is malformed, tampered with or sealed for another context. */
export function unsealOrderToken(key: Buffer, sealed: string, ctx: SealContext): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 12 + 1 + 16) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAAD(aad(ctx));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([
      decipher.update(raw.subarray(12, raw.length - 16)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
