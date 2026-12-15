import { getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  buildMemoTx,
  CallLog,
  getHoldings,
  getTransaction,
  MEMO_PROGRAM_ID,
  RpcError,
  rpc,
  TOKEN_2022_PROGRAM_ID,
  uiAmount,
} from "../src";
import { MINT_A, MINT_B, OWNER, routeFetch } from "./helpers";

const RPC = "https://rpc.example.test/?api-key=secret";

function acct(mint: string, amount: string, decimals: number) {
  return { account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals } } } } } };
}

describe("TOKEN_2022_PROGRAM_ID", () => {
  it("is the real Token-2022 program id (mainnet RPC rejects any other with -32602)", () => {
    expect(TOKEN_2022_PROGRAM_ID).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  });
});

describe("getHoldings", () => {
  it("reads both token programs, sums per mint and drops zero balances", async () => {
    const f = routeFetch({
      getTokenAccountsByOwner: (init?: RequestInit) =>
        String(init?.body).includes(TOKEN_2022_PROGRAM_ID)
          ? { result: { value: [acct(MINT_B, "7", 0)] } }
          : {
              result: {
                value: [acct(MINT_A, "5", 2), acct(MINT_A, "10", 2), acct("ZERO", "0", 0)],
              },
            },
    });
    const log = new CallLog();
    const out = await getHoldings(OWNER, { rpcUrl: RPC, fetch: f, log });
    expect(out).toMatchObject([
      { mint: MINT_A, rawAmount: "15", decimals: 2, program: "spl-token" },
      { mint: MINT_B, rawAmount: "7", decimals: 0, program: "token-2022" },
    ]);
    // Each balance carries the RPC call that returned it.
    expect(out[0]?.balanceRefs).toEqual([
      expect.objectContaining({ source: "solana-rpc", endpoint: "getTokenAccountsByOwner" }),
    ]);
    expect(uiAmount(out[0] as (typeof out)[0])).toBeCloseTo(0.15);
    expect(JSON.stringify(log)).not.toContain("secret");
  });
});

describe("buildMemoTx", () => {
  it("returns an unsigned transaction with one Memo instruction", async () => {
    const f = routeFetch({
      getLatestBlockhash: {
        result: {
          value: {
            blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k",
            lastValidBlockHeight: 100,
          },
        },
      },
    });
    const tx = await buildMemoTx("token-room:v1:abc", OWNER, { rpcUrl: RPC, fetch: f });
    const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(tx.base64));
    expect(Object.values(decoded.signatures).every((s) => s === null)).toBe(true);
    expect(Buffer.from(decoded.messageBytes).toString("utf8")).toContain("token-room:v1:abc");
    expect(tx.summary).toContain("memo");
    expect(MEMO_PROGRAM_ID).toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
  });

  it("refuses an oversized memo", async () => {
    await expect(buildMemoTx("x".repeat(401), OWNER, { rpcUrl: RPC })).rejects.toThrow(/max/);
  });
});

describe("getTransaction", () => {
  it("reads memo, status and net token balance changes", async () => {
    const f = routeFetch({
      getTransaction: {
        result: {
          blockTime: 1765540800,
          meta: {
            err: null,
            preTokenBalances: [
              {
                accountIndex: 1,
                mint: MINT_A,
                owner: "SPONSOR",
                uiTokenAmount: { amount: "1000" },
              },
            ],
            postTokenBalances: [
              { accountIndex: 1, mint: MINT_A, owner: "SPONSOR", uiTokenAmount: { amount: "400" } },
              { accountIndex: 2, mint: MINT_A, owner: "WINNER", uiTokenAmount: { amount: "600" } },
            ],
          },
          transaction: {
            message: {
              accountKeys: [{ pubkey: "SPONSOR", signer: true }],
              instructions: [{ program: "spl-memo", parsed: "hello" }],
            },
          },
        },
      },
    });
    const out = await getTransaction("SIG", { rpcUrl: RPC, fetch: f });
    expect(out).toMatchObject({ status: "confirmed", feePayer: "SPONSOR", memo: "hello" });
    expect(out.blockTime).toBe("2025-12-12T12:00:00.000Z");
    expect(out.tokenBalanceChanges).toEqual([
      { owner: "SPONSOR", mint: MINT_A, rawDelta: "-600" },
      { owner: "WINNER", mint: MINT_A, rawDelta: "600" },
    ]);
  });

  it("reports not_found", async () => {
    const f = routeFetch({ getTransaction: { result: null } });
    expect(await getTransaction("SIG", { rpcUrl: RPC, fetch: f })).toMatchObject({
      status: "not_found",
    });
  });
});

describe("rpc", () => {
  const PATH_KEY = "https://node.example.test/abcdef0123456789abcdef/";

  it("rethrows an upstream error without the RPC URL or key, in message or cause", async () => {
    const f = routeFetch({
      getBalance: { error: { code: -32000, message: `bad request to ${RPC} (key secret)` } },
    });
    const log = new CallLog();
    const err = await rpc("getBalance", [], { rpcUrl: RPC, fetch: f, log }).catch((e) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err.cause).toBeUndefined();
    for (const text of [err.message, String(err.stack), JSON.stringify(log)]) {
      expect(text).not.toContain(RPC);
      expect(text).not.toContain("secret");
    }
  });

  it("redacts a key carried in the URL path and in fetch failures", async () => {
    const f = (async () => {
      throw new TypeError(`fetch failed for ${PATH_KEY}`);
    }) as unknown as typeof fetch;
    const err = await rpc("getBalance", [], { rpcUrl: PATH_KEY, fetch: f }).catch((e) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err.message).not.toContain("abcdef0123456789abcdef");
    expect(String(err.stack)).not.toContain("abcdef0123456789abcdef");
  });

  it("treats a body without result as malformed, not as an empty result", async () => {
    const f = routeFetch({ getTransaction: {} });
    await expect(getTransaction("SIG", { rpcUrl: RPC, fetch: f })).rejects.toThrow(
      /malformed response/,
    );
  });

  it("rejects non-object bodies", async () => {
    for (const body of [null, [], "ok", 1]) {
      const f = routeFetch({ getBalance: body });
      await expect(rpc("getBalance", [], { rpcUrl: RPC, fetch: f })).rejects.toThrow(
        /malformed response/,
      );
    }
  });

  it("turns an error envelope into an RpcError carrying only the numeric code", async () => {
    const f = routeFetch({ getTransaction: { error: { code: -32602, message: "invalid sig" } } });
    const err = await getTransaction("SIG", { rpcUrl: RPC, fetch: f }).catch((e) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err.method).toBe("getTransaction");
    expect(err.message).toBe("RPC getTransaction: rpc_error -32602");
  });

  it("reports HTTP failures with the status only", async () => {
    const f = (async () =>
      new Response("upstream says shortkey", { status: 401 })) as unknown as typeof fetch;
    const err = await rpc("getBalance", [], { rpcUrl: RPC, fetch: f }).catch((e) => e);
    expect(err.message).toBe("RPC getBalance: http_error 401");
  });

  // Upstream text can echo any credential-bearing URL part in any encoding, at any length. None of
  // it may reach the thrown error (message, stack) or the call log.
  describe("never leaks credentials echoed by the upstream", () => {
    const cases: { name: string; url: string; echoed: string; secrets: string[] }[] = [
      {
        name: "short path key",
        url: "https://node.example.test/v2/shortkey",
        echoed: "invalid key shortkey",
        secrets: ["shortkey"],
      },
      {
        name: "query key echoed percent-encoded",
        url: "https://node.example.test/?api-key=abc%2Fdef",
        echoed: "bad api-key abc%2Fdef",
        secrets: ["abc%2Fdef", "abc/def"],
      },
      {
        name: "query key echoed decoded",
        url: "https://node.example.test/?api-key=abc%2Fdef",
        echoed: "bad api-key abc/def",
        secrets: ["abc%2Fdef", "abc/def"],
      },
      {
        name: "path key echoed decoded",
        url: "https://node.example.test/abcdefghijkl%2Fmnop",
        echoed: "unknown key abcdefghijkl/mnop",
        secrets: ["abcdefghijkl", "mnop"],
      },
      {
        name: "userinfo password echoed decoded",
        url: "https://user:p%40ssword123456789@node.example.test/",
        echoed: "auth failed for user:p@ssword123456789",
        secrets: ["p@ssword123456789", "p%40ssword123456789", "ssword123456789"],
      },
    ];

    for (const c of cases) {
      const check = (err: unknown, log: CallLog) => {
        expect(err).toBeInstanceOf(RpcError);
        const e = err as RpcError;
        expect(e.cause).toBeUndefined();
        for (const text of [e.message, String(e.stack), JSON.stringify(log)]) {
          for (const s of [...c.secrets, c.url]) expect(text).not.toContain(s);
        }
      };

      it(`${c.name}: JSON-RPC error message`, async () => {
        const f = routeFetch({ getBalance: { error: { code: -32000, message: c.echoed } } });
        const log = new CallLog();
        check(await rpc("getBalance", [], { rpcUrl: c.url, fetch: f, log }).catch((e) => e), log);
      });

      it(`${c.name}: fetch failure`, async () => {
        const f = (async () => {
          throw new TypeError(`fetch failed: ${c.echoed} (${c.url})`);
        }) as unknown as typeof fetch;
        const log = new CallLog();
        check(await rpc("getBalance", [], { rpcUrl: c.url, fetch: f, log }).catch((e) => e), log);
      });

      it(`${c.name}: non-JSON body`, async () => {
        const f = (async () => new Response(c.echoed, { status: 200 })) as unknown as typeof fetch;
        const log = new CallLog();
        check(await rpc("getBalance", [], { rpcUrl: c.url, fetch: f, log }).catch((e) => e), log);
      });
    }
  });

  it("keeps an explicit null result", async () => {
    const f = routeFetch({ getBalance: { result: null } });
    expect((await rpc("getBalance", [], { rpcUrl: RPC, fetch: f })).result).toBeNull();
  });

  it("makes holdings fail when value is not an array instead of reporting an empty wallet", async () => {
    for (const result of [{ value: "" }, { value: null }, { value: {} }, {}, null, "", 0, false]) {
      const f = routeFetch({ getTokenAccountsByOwner: { result } });
      await expect(getHoldings(OWNER, { rpcUrl: RPC, fetch: f })).rejects.toBeInstanceOf(RpcError);
    }
  });

  it("makes holdings fail on a malformed account entry", async () => {
    const bad = [
      null,
      {},
      { account: { data: { parsed: { info: { mint: MINT_A } } } } },
      acct("", "1", 0),
      acct(MINT_A, "-1", 0),
      acct(MINT_A, "1.5", 0),
      acct(MINT_A, "abc", 0),
      acct(MINT_A, "1", -1),
      acct(MINT_A, "1", 1.5),
      {
        account: {
          data: { parsed: { info: { mint: MINT_A, tokenAmount: { amount: 1, decimals: 0 } } } },
        },
      },
    ];
    for (const entry of bad) {
      const f = routeFetch({ getTokenAccountsByOwner: { result: { value: [entry] } } });
      await expect(getHoldings(OWNER, { rpcUrl: RPC, fetch: f })).rejects.toBeInstanceOf(RpcError);
    }
  });

  it("reports not_found only for an explicit null transaction result", async () => {
    for (const result of [false, 0, "", [], {}, { transaction: {} }, 1]) {
      const f = routeFetch({ getTransaction: { result } });
      await expect(getTransaction("SIG", { rpcUrl: RPC, fetch: f })).rejects.toBeInstanceOf(
        RpcError,
      );
    }
  });

  it("reports failed for object or string transaction errors", async () => {
    for (const err of [{ InstructionError: [0, "Custom"] }, "AccountNotFound"]) {
      const result = {
        blockTime: 1,
        meta: { err },
        transaction: { message: { accountKeys: [], instructions: [] } },
      };
      const f = routeFetch({ getTransaction: { result } });
      expect((await getTransaction("SIG", { rpcUrl: RPC, fetch: f })).status).toBe("failed");
    }
  });

  it("rejects a transaction with malformed fields", async () => {
    const good = {
      blockTime: 1,
      meta: { err: null },
      transaction: { message: { accountKeys: [{ pubkey: "P", signer: true }], instructions: [] } },
    };
    const f0 = routeFetch({ getTransaction: { result: good } });
    expect((await getTransaction("SIG", { rpcUrl: RPC, fetch: f0 })).status).toBe("confirmed");
    const bad = [
      { ...good, blockTime: "1" },
      { ...good, meta: "x" },
      { ...good, meta: { err: false } },
      { ...good, meta: { err: 0 } },
      { ...good, meta: { err: "" } },
      { ...good, meta: { err: [] } },
      { ...good, blockTime: 1e20 },
      { ...good, blockTime: 8.64e15 },
      { ...good, blockTime: 1.5 },
      { ...good, meta: {} },
      { ...good, meta: { err: null, postTokenBalances: [{ mint: MINT_A }] } },
      { ...good, meta: { err: null, innerInstructions: [{}] } },
      { ...good, transaction: { message: { accountKeys: "x", instructions: [] } } },
      { ...good, transaction: { message: { accountKeys: [], instructions: {} } } },
    ];
    for (const result of bad) {
      const f = routeFetch({ getTransaction: { result } });
      await expect(getTransaction("SIG", { rpcUrl: RPC, fetch: f })).rejects.toBeInstanceOf(
        RpcError,
      );
    }
  });

  it("makes holdings fail on a malformed response instead of crashing on undefined", async () => {
    const f = routeFetch({ getTokenAccountsByOwner: {} });
    await expect(getHoldings(OWNER, { rpcUrl: RPC, fetch: f })).rejects.toBeInstanceOf(RpcError);
  });
});
