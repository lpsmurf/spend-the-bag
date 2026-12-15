import { describe, expect, it } from "vitest";
import {
  associatedTokenAddress,
  buildX402UsdcTransfer,
  inspectX402UsdcTransfer,
  prepareX402UsdcTransfer,
  USDC_MINT,
} from "../src";

const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const PAY_TO = "8JxQznqaAgDgarkd9MNhyrDDRF7zuLKvV86WbGV54FA7";
const FEE_PAYER = "BFK9TLC3edb13K6v4YyH3DwPb5DSUpkWvb7XnqCL9b4F";
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";

describe("x402 USDC transfer", () => {
  it("builds the three-instruction shape and reads it back", async () => {
    const b64 = await buildX402UsdcTransfer({
      owner: OWNER,
      payTo: PAY_TO,
      feePayer: FEE_PAYER,
      amount: 5_000_000n,
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 100n,
    });
    const check = inspectX402UsdcTransfer(b64);
    expect(check.feePayer).toBe(FEE_PAYER);
    expect(check.owner).toBe(OWNER);
    expect(check.mint).toBe(USDC_MINT);
    expect(check.amount).toBe(5_000_000n);
    expect(check.destination).toBe(await associatedTokenAddress(PAY_TO, USDC_MINT));
    expect(check.ownerSigned).toBe(false);
  });

  it("rejects a transaction that is not the payment shape", async () => {
    const { buildMemoTx } = await import("../src");
    const memo = await buildMemoTx("hi", OWNER, {
      rpcUrl: "http://rpc.test",
      fetch: async () =>
        new Response(
          JSON.stringify({ result: { value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1 } } }),
        ),
    });
    expect(() => inspectX402UsdcTransfer(memo.base64)).toThrow(/3 instructions/);
  });

  it("asks for a finalized blockhash", async () => {
    let params: unknown;
    const tx = await prepareX402UsdcTransfer(
      { owner: OWNER, payTo: PAY_TO, feePayer: FEE_PAYER, amount: 1_250_000n },
      {
        rpcUrl: "http://rpc.test",
        fetch: async (_u, init) => {
          params = JSON.parse(String(init?.body)).params;
          return new Response(
            JSON.stringify({
              result: { value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1 } },
            }),
          );
        },
      },
    );
    expect(params).toEqual([{ commitment: "finalized" }]);
    expect(tx.summary).toContain("1.25 USDC");
  });
});
