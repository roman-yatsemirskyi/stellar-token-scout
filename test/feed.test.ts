import { Keypair } from "@stellar/stellar-sdk";
import { listen } from "./listen.js";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createFeed, feedCodes } from "../src/feed.js";
import type { Horizon } from "../src/horizon.js";

const USDC = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const FAKE1 = Keypair.random().publicKey();
const FAKE2 = Keypair.random().publicKey();
const rec = (code: string, issuer: string, holders: number, cb = 0) => ({ asset_code: code, asset_issuer: issuer, paging_token: `${code}_${issuer}`, accounts: { authorized: holders }, num_claimable_balances: cb, num_liquidity_pools: 0, flags: {} });

/** Horizon double: /assets returns the given issuers for USDC and nothing for other codes. */
const horizon = (usdc: () => unknown[], calls: string[] = []) => ({
  get: async (_p: string, q: Record<string, string>) => { calls.push(q.asset_code); return { _embedded: { records: q.asset_code === "USDC" ? usdc() : [] } }; },
}) as unknown as Horizon;

describe("counterfeit feed", () => {
  it("lists every other issuer of a registered code, ranked by reach, and leaves the official one out", async () => {
    const feed = createFeed({ horizon: horizon(() => [rec("USDC", USDC, 2_600_000), rec("USDC", FAKE1, 10, 500), rec("USDC", FAKE2, 300)]), directory: false });
    const f = await feed.get();
    const usdc = f.brands.find((b) => b.code === "USDC")!;
    expect(usdc.impostors).toBe(2);
    expect(usdc.top.map((x) => x.issuer)).toEqual([FAKE1, FAKE2]); // 10 holders + 500 airdrops outrank 300 holders
    expect(usdc.accountsReached).toBe(310);
    expect(f.totals.pendingClaimableBalances).toBe(500);
  });

  it("does not treat codes with several legitimate issuers (XRP, EURC, BTC) as brands", () => {
    const codes = feedCodes();
    expect(codes).toContain("USDC");
    for (const c of ["XRP", "EURC", "BTC", "ETH"]) expect(codes).not.toContain(c);
  });

  it("marks directory status for the top entries and survives a directory outage", async () => {
    const feed = createFeed({
      horizon: horizon(() => [rec("USDC", FAKE1, 10), rec("USDC", FAKE2, 5)]),
      directory: async (i) => { if (i === FAKE2) throw new Error("down"); return { address: i, name: "Fake Asset", tags: ["malicious"] }; },
      retryDelayMs: 0,
    });
    const top = (await feed.get()).brands.find((b) => b.code === "USDC")!.top;
    expect(top[0].directory).toMatchObject({ status: "flagged", name: "Fake Asset" });
    expect(top[1].directory).toMatchObject({ status: "unknown" });
  });

  it("retries directory misses once, slowly, and reuses the last known status when the directory is down later", async () => {
    let calls = 0, down = false;
    const feed = createFeed({
      horizon: horizon(() => [rec("USDC", FAKE1, 10)]), ttlMs: 0, retryDelayMs: 0,
      directory: async (i) => { calls++; if (down || calls === 1) throw new Error("429"); return { address: i, name: "Fake Asset", tags: ["malicious"] }; },
    });
    expect((await feed.get()).brands.find((b) => b.code === "USDC")!.top[0].directory).toMatchObject({ status: "flagged" });
    expect(calls).toBe(2);
    down = true;
    const before = calls;
    await feed.get(); // starts a refresh while serving the old snapshot
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(before + 1); // the refresh failed once and reused the last known status instead of retrying
    expect((await feed.get()).brands.find((b) => b.code === "USDC")!.top[0].directory).toMatchObject({ status: "flagged" });
  });

  it("caches for the TTL and marks issuers that appear after the first snapshot as new", async () => {
    let t = 0; const calls: string[] = [];
    let list = [rec("USDC", FAKE1, 10)];
    const feed = createFeed({ horizon: horizon(() => list, calls), directory: false, ttlMs: 1000, now: () => new Date(t) });
    await feed.get();
    const n1 = calls.length;
    await feed.get();
    expect(calls.length).toBe(n1); // served from cache
    list = [rec("USDC", FAKE1, 10), rec("USDC", FAKE2, 1)];
    t = 5000;
    await feed.get(); // stale: returns the old snapshot and refreshes in the background
    await new Promise((r) => setTimeout(r, 20));
    const f = await feed.get();
    const usdc = f.brands.find((b) => b.code === "USDC")!;
    expect(usdc.top.find((x) => x.issuer === FAKE2)!.firstSeenAt).toBe(new Date(5000).toISOString());
    expect(usdc.top.find((x) => x.issuer === FAKE1)!.firstSeenAt).toBeNull();
    expect(f.totals.newSinceStart).toBe(1);
  });

  it("records a failing code as an error instead of failing the whole feed", async () => {
    const h = { get: async (_p: string, q: Record<string, string>) => { if (q.asset_code === "AQUA") throw new Error("Horizon 503"); return { _embedded: { records: [] } }; } } as unknown as Horizon;
    const f = await createFeed({ horizon: h, directory: false }).get();
    expect(f.errors).toEqual(["AQUA: Horizon 503"]);
  });
});

describe("feed routes", () => {
  const servers: Array<{ close(): void }> = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); });

  it("GET /api/feed returns the feed; /feed serves the page; 503 when disabled", async () => {
    const used = { has: () => false, add: () => undefined, delete: () => true, save: () => undefined } as never;
    const feed = createFeed({ horizon: horizon(() => [rec("USDC", FAKE1, 7)]), directory: false });
    const on = createApp({ signer: Keypair.random(), used, indexHtml: "x", feed, feedHtml: "<html>FEED</html>" });
    const off = createApp({ signer: Keypair.random(), used, indexHtml: "x" });
    const urls = new Map<unknown, string>();
    for (const a of [on, off]) { urls.set(a, await listen(a)); servers.push(a); }
    const base = (a: typeof on) => urls.get(a)!;
    const d = await (await fetch(`${base(on)}/api/feed`)).json();
    expect(d.brands.find((b: { code: string }) => b.code === "USDC").impostors).toBe(1);
    expect(await (await fetch(`${base(on)}/feed`)).text()).toContain("FEED");
    expect((await fetch(`${base(off)}/api/feed`)).status).toBe(503);
  });
});
