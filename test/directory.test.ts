import { describe, expect, it } from "vitest";
import { scout } from "../src/scout.js";
import { fetchDirectory, type DirectoryEntry } from "../src/checks/directory.js";
import { account, fakeHorizon, ISSUER, tomlFail } from "./fixtures.js";

// Regression cases from the 2026-12-20 review. Each fixture mirrors what mainnet Horizon and the
// Stellar Expert directory returned for the real asset that day (issuer replaced by a test key).
const NOW = new Date("2026-12-20T00:00:00Z");
const dir = (e: Omit<DirectoryEntry, "address"> | null) => async (address: string) => (e ? { address, ...e } : null);
const run = (code: string, fake: any, entry: Omit<DirectoryEntry, "address"> | null = null) =>
  scout({ code, issuer: ISSUER }, { horizon: fakeHorizon(fake), fetchToml: tomlFail(), now: () => NOW, directory: dir(entry) });
const ids = (r: { findings: { id: string }[] }) => r.findings.map((f) => f.id);
const find = (r: { findings: { id: string; points: number; severity: string; title: string }[] }, id: string) => r.findings.find((f) => f.id === id);
const holders = (code: string, ...amounts: number[]) =>
  amounts.map((a) => ({ balances: [{ asset_code: code, asset_issuer: ISSUER, balance: String(a) }] }));
const old = "2019-01-01T00:00:00Z";

describe("Stellar Expert directory", () => {
  it("a token flagged malicious is likely-scam even when every on-chain signal looks healthy (eDESCRIPT case)", async () => {
    const r = await run("eDESCRIPT", { account: account({ home_domain: "example.com" }), firstOpAt: old, asset: { accounts: { authorized: 50_000 }, num_liquidity_pools: 5 }, path: 500 },
      { name: "exlm-SCAM", tags: ["malicious", "unsafe"] });
    expect(ids(r)).toContain("directory.flagged");
    expect(find(r, "directory.flagged")!.severity).toBe("critical");
    expect(r.verdict).toBe("likely-scam");
    expect(r.score).toBeLessThanOrEqual(10);
  });

  it("an identified issuer reusing a registered code is not called a counterfeit (XRP by Firefly case)", async () => {
    const r = await run("XRP", { account: account({ home_domain: "fchain.io" }), firstOpAt: old, asset: { accounts: { authorized: 57_673 }, num_liquidity_pools: 4 }, path: 300 },
      { name: "Firefly", domain: "fchain.io", tags: ["issuer", "anchor"] });
    const imp = find(r, "known.impersonation")!;
    expect(imp.severity).toBe("medium");
    expect(r.verdict).not.toBe("likely-scam");
    expect(r.verdict).not.toBe("high-risk");
  });

  it("the same code from an unknown issuer is still a counterfeit", async () => {
    const r = await run("XRP", { account: account(), firstOpAt: old, asset: { accounts: { authorized: 57_673 } }, path: 300 }, null);
    expect(find(r, "known.impersonation")!.severity).not.toBe("medium");
    expect(r.verdict).not.toBe("likely-legit");
  });

  it("a regulated, permissioned stablecoin is not scored as a scam (MoneyGram MGUSD case)", async () => {
    const r = await run("MGUSD", {
      account: account({ home_domain: "moneygram.com", flags: { auth_required: true, auth_revocable: true, auth_clawback_enabled: true } }),
      firstOpAt: old, asset: { accounts: { authorized: 40 } }, path: null, holders: holders("MGUSD", 900, 50, 50),
    }, { name: "Moneygram - MGUSD", tags: ["issuer"] });
    for (const id of ["issuer.clawback", "issuer.revocable", "issuer.auth_required", "market.no_exit"]) expect(find(r, id)!.points, id).toBe(0);
    expect(find(r, "market.no_exit")!.title).toMatch(/Permissioned/);
    expect(r.verdict).not.toBe("likely-scam");
    expect(r.verdict).not.toBe("high-risk");
  });

  it("permission flags are still penalized when the issuer is not identified", async () => {
    const r = await run("FOO", { account: account({ flags: { auth_clawback_enabled: true } }), asset: { accounts: { authorized: 2500 } }, path: 10 }, null);
    expect(find(r, "issuer.clawback")!.points).toBeGreaterThan(0);
  });

  it("a directory outage is reported as unverified, never as clean", async () => {
    const r = await scout({ code: "FOO", issuer: ISSUER }, {
      horizon: fakeHorizon({ account: account(), asset: null }), fetchToml: tomlFail(), now: () => NOW,
      directory: async () => { throw new Error("Stellar Expert directory HTTP 503"); },
    });
    expect(r.unverified.join(" ")).toMatch(/stellar-expert-directory: .*503/);
    expect(r.verdict).not.toBe("likely-legit");
    expect(r.score).toBeLessThanOrEqual(69);
  });

  it("eDESCRIPT during a directory outage is not rated likely-legit (capped at 69)", async () => {
    const fake = { account: account({ home_domain: "example.com" }), firstOpAt: old, asset: { accounts: { authorized: 50_000 }, num_liquidity_pools: 5 }, path: 500 };
    const healthy = await run("eDESCRIPT", fake, null);
    expect(healthy.verdict).toBe("likely-legit"); // on-chain signals alone look clean: the directory is what catches it
    const down = await scout({ code: "eDESCRIPT", issuer: ISSUER }, {
      horizon: fakeHorizon(fake), fetchToml: tomlFail(), now: () => NOW,
      directory: async () => { throw new Error("timeout"); },
    });
    expect(down.score).toBe(69);
    expect(down.verdict).toBe("caution");
  });

  it("clawback on a registered issuer is shown as information, not as a high-risk finding", async () => {
    const USDC = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
    const r = await scout({ code: "USDC", issuer: USDC }, {
      horizon: fakeHorizon({ account: account({ flags: { auth_clawback_enabled: true } }), firstOpAt: old, asset: { accounts: { authorized: 50_000 } }, path: 500 }),
      fetchToml: tomlFail(), now: () => NOW, directory: dir(null),
    });
    const f = find(r, "issuer.clawback")!;
    expect(f.severity).toBe("info");
    expect(f.points).toBe(0);
  });

  it("fetchDirectory retries once on a 5xx or a network error", async () => {
    let n = 0;
    const flaky = (async () => { n++; if (n === 1) return new Response("", { status: 503 }); return new Response(JSON.stringify({ address: ISSUER, name: "X" }), { status: 200 }); }) as unknown as typeof fetch;
    expect(await fetchDirectory(ISSUER, flaky)).toMatchObject({ name: "X" });
    expect(n).toBe(2);
  });

  it("fetchDirectory: 404 means not listed, other errors throw, foreign addresses are ignored", async () => {
    const res = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await fetchDirectory(ISSUER, res(404))).toBeNull();
    await expect(fetchDirectory(ISSUER, res(500))).rejects.toThrow(/HTTP 500/);
    expect(await fetchDirectory(ISSUER, res(200, { address: "GOTHER", name: "x" }))).toBeNull();
    expect(await fetchDirectory(ISSUER, res(200, { address: ISSUER, name: "Firefly", tags: ["issuer"] }))).toMatchObject({ name: "Firefly" });
  });
});

describe("thin or worthless markets", () => {
  it("a stablecoin-named token that sells for ~0 XLM is not legit even with a stellar.toml (fake RLUSD case)", async () => {
    const r = await run("RLUSD", { account: account({ home_domain: "example.com" }), firstOpAt: old, asset: { accounts: { authorized: 30 } }, path: 0.0001, holders: holders("RLUSD", 62, 20, 18) });
    expect(ids(r)).toContain("market.depeg");
    expect(ids(r)).not.toContain("market.exit");
    expect(["high-risk", "likely-scam"]).toContain(r.verdict);
  });

  it("a dust exit earns no liquidity bonus", async () => {
    const r = await run("FOO", { account: account(), firstOpAt: old, asset: { accounts: { authorized: 2500 } }, path: 0.2 });
    expect(ids(r)).toContain("market.exit_dust");
    expect(ids(r)).not.toContain("market.exit");
  });

  it("a cheap but liquid token (AQUA-like: 100 units < 1 XLM, yet 10 XLM can be paid out) keeps the liquidity bonus", async () => {
    const r = await run("CHEAP", { account: account(), firstOpAt: old, asset: { accounts: { authorized: 150_000 } }, path: 0.4, receive: true });
    expect(ids(r)).not.toContain("market.exit_dust");
    expect(r.findings.find((f) => f.id === "market.exit")?.title).toMatch(/Low unit price/);
  });

  it("under 100 holders the score is capped below likely-legit", async () => {
    const r = await run("FOO", { account: account({ home_domain: "example.com" }), firstOpAt: old, asset: { accounts: { authorized: 40 } }, path: 50, holders: holders("FOO", 30, 30, 40) },
      { name: "Some project", tags: ["issuer"] });
    expect(r.score).toBeLessThanOrEqual(69);
    expect(r.verdict).not.toBe("likely-legit");
    expect(ids(r)).toContain("market.thin_cap");
  });

  it("a real stablecoin price is not a depeg", async () => {
    const r = await run("EURX", { account: account(), firstOpAt: old, asset: { accounts: { authorized: 2500 } }, path: 450 });
    expect(ids(r)).not.toContain("market.depeg");
    expect(ids(r)).toContain("market.exit");
  });
});
