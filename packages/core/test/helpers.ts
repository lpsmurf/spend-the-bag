import { vi } from "vitest";

/** Routes fetch calls by URL substring to synthetic JSON bodies (shape only, never real prices). */
export function routeFetch(routes: Record<string, unknown | ((init?: RequestInit) => unknown)>) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? String(init.body) : "";
    for (const [needle, value] of Object.entries(routes)) {
      if (u.includes(needle) || body.includes(`"method":"${needle}"`)) {
        const v =
          typeof value === "function" ? (value as (i?: RequestInit) => unknown)(init) : value;
        if (v instanceof Response) return v;
        return new Response(JSON.stringify(v), { status: 200 });
      }
    }
    return new Response(`no route for ${u}`, { status: 404 });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

export const MINT_A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
export const MINT_B = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
export const MINT_C = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
export const MINT_D = "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
export const OWNER = "11111111111111111111111111111111";
