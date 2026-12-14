import { describe, expect, it } from "vitest";
import { scout, parseAsset } from "../src/scout.js";
import { levenshtein, normalizeCode } from "../src/known.js";
import { isSafeDomain } from "../src/toml.js";
import { account, CIRCLE, fakeHorizon, ISSUER, tomlFail, tomlOk } from "./fixtures.js";

const NOW = new Date("2026-12-14T00:00:00Z");
const run = (code: string, issuer: string, fake: any, toml = tomlFail()) =>
  scout({ code, issuer }, { horizon: fakeHorizon(fake), fetchToml: toml, now: () => NOW });
const ids = (r: { findings: { id: string }[] }) => r.findings.map((f) => f.id);

const healthyAsset = { accounts: { authorized: 2500 }, num_liquidity_pools: 3, num_claimable_balances: 0 };

describe("impersonation", () => {
  it("flags USDC from a non-Circle issuer as critical and caps score", async () => {
    const r = await run("USDC", ISSUER, { account: account(), firstOpAt: "2026-12-10T00:00:00Z", asset: { accounts: { authorized: 5 } }, path: null });
    expect(ids(r)).toContain("known.impersonation");
    expect(r.verdict).toBe("likely-scam");
    expect(r.score).toBeLessThanOrEqual(10);
  });
  it("detects case-folded and homoglyph look-alikes", async () => {
    for (const code of ["usdc", "USDc"]) expect(ids(await run(code, ISSUER, { account: account(), asset: null }))).toContain("known.impersonation");
    expect(ids(await run("U5DC", ISSUER, { account: account(), asset: null }))).toContain("known.lookalike");
  });
  it("treats a credit asset named XLM as counterfeit native", async () => {
    expect(ids(await run("XLM", ISSUER, { account: account(), asset: null }))).toContain("known.fake_native");
  });
  it("brand impersonation: PAYPAL, MICROSOFT, TETHER from a random issuer are never legit", async () => {
    for (const code of ["PAYPAL", "MICROSOFT", "TETHER", "paypal", "APPLE"]) {
      const r = await run(code, ISSUER, { account: account({ home_domain: "example.com" }), firstOpAt: "2019-01-01T00:00:00Z", asset: { accounts: { authorized: 50000 }, num_liquidity_pools: 50 }, path: 100 });
      expect(ids(r), code).toContain("known.brand_impersonation");
      expect(r.verdict, code).not.toBe("likely-legit");
      expect(r.score, code).toBeLessThanOrEqual(40);
    }
    const t = await run("TETHER", ISSUER, { account: account(), asset: null });
    expect(t.verdict).toBe("likely-scam");
  });
  it("does not flag registered assets or ordinary codes as brand impersonation", async () => {
    expect(ids(await run("FOO", ISSUER, { account: account(), asset: null }))).not.toContain("known.brand_impersonation");
    const r = await run("USDC", CIRCLE, { account: account({ home_domain: "circle.com" }), asset: { accounts: { authorized: 2_000_000 } }, path: 800 });
    expect(ids(r)).not.toContain("known.brand_impersonation");
  });
  it("recognizes the official issuer", async () => {
    const r = await run("USDC", CIRCLE, { account: account({ home_domain: "circle.com", flags: { auth_revocable: true } }), firstOpAt: "2019-01-01T00:00:00Z", asset: { accounts: { authorized: 2_000_000 }, num_liquidity_pools: 900 }, path: 800 });
    expect(ids(r)).toContain("known.official");
    expect(r.verdict).toBe("likely-legit");
    expect(r.findings.find((f) => f.id === "issuer.revocable")?.points).toBe(0);
  });
});

describe("issuer flags", () => {
  it("penalizes clawback, revocable, auth_required", async () => {
    const r = await run("FOO", ISSUER, { account: account({ flags: { auth_clawback_enabled: true, auth_revocable: true, auth_required: true } }), asset: healthyAsset, path: 10 });
    expect(ids(r)).toEqual(expect.arrayContaining(["issuer.clawback", "issuer.revocable", "issuer.auth_required"]));
  });
  it("flags missing issuer account as critical", async () => {
    const r = await run("FOO", ISSUER, { account: null, asset: null });
    expect(ids(r)).toContain("issuer.missing");
    expect(r.verdict).toBe("likely-scam");
  });
  it("scores account age", async () => {
    expect(ids(await run("FOO", ISSUER, { account: account(), firstOpAt: "2026-12-12T00:00:00Z", asset: healthyAsset, path: 1 }))).toContain("issuer.age");
    const old = await run("FOO", ISSUER, { account: account(), firstOpAt: "2020-01-01T00:00:00Z", asset: healthyAsset, path: 1 });
    expect(old.findings.find((f) => f.id === "issuer.age")?.severity).toBe("positive");
  });
  it("rewards a locked issuer", async () => {
    const r = await run("FOO", ISSUER, { account: account({ signers: [{ weight: 0, key: ISSUER, type: "ed25519_public_key" }] }), asset: healthyAsset, path: 1 });
    expect(ids(r)).toContain("issuer.locked");
  });
});

describe("stellar.toml", () => {
  const base = { account: account(), asset: healthyAsset, path: 5 };
  it("positive when the domain lists the exact asset", async () => {
    const r = await run("FOO", ISSUER, base, tomlOk({ CURRENCIES: [{ code: "FOO", issuer: ISSUER }] }));
    expect(ids(r)).toContain("toml.listed");
  });
  it("high risk when the domain lists a different issuer for the code", async () => {
    const r = await run("FOO", ISSUER, base, tomlOk({ CURRENCIES: [{ code: "FOO", issuer: CIRCLE }] }));
    expect(ids(r)).toContain("toml.issuer_mismatch");
  });
  it("penalizes a toml that does not mention the asset", async () => {
    expect(ids(await run("FOO", ISSUER, base, tomlOk({ VERSION: "2.0.0" })))).toContain("toml.not_listed");
  });
  it("penalizes missing home_domain and unreachable toml", async () => {
    expect(ids(await run("FOO", ISSUER, { ...base, account: account({ home_domain: undefined }) }))).toContain("toml.no_domain");
    expect(ids(await run("FOO", ISSUER, base, tomlFail("timeout")))).toContain("toml.unreachable");
  });
  it("does not penalize an official issuer whose toml is unreachable but reports it as unverified", async () => {
    const r = await run("USDC", CIRCLE, { account: account({ home_domain: "circle.com" }), asset: healthyAsset, path: 5 });
    expect(ids(r)).not.toContain("toml.unreachable");
    expect(r.unverified.join()).toMatch(/stellar\.toml/);
  });
});

describe("market", () => {
  const acc = { account: account() };
  it("flags no exit path and tiny holder base", async () => {
    const r = await run("FOO", ISSUER, { ...acc, asset: { accounts: { authorized: 3 } }, path: null });
    expect(ids(r)).toEqual(expect.arrayContaining(["market.no_exit", "market.holders"]));
  });
  it("flags an asset nobody holds", async () => {
    expect(ids(await run("FOO", ISSUER, { ...acc, asset: null }))).toContain("market.no_holders");
  });
  it("flags wash trading among few accounts", async () => {
    const trades = Array.from({ length: 30 }, (_, i) => ({ ledger_close_time: "2026-12-10T00:00:00Z", base_account: i % 2 ? "GA" : "GB", counter_account: "GC" }));
    expect(ids(await run("FOO", ISSUER, { ...acc, asset: healthyAsset, path: 5, trades }))).toContain("market.wash");
  });
  it("flags concentration", async () => {
    const mk = (b: string) => ({ balances: [{ asset_code: "FOO", asset_issuer: ISSUER, balance: b }] });
    const r = await run("FOO", ISSUER, { ...acc, asset: { accounts: { authorized: 3 } }, holders: [mk("950"), mk("30"), mk("20")], path: 1 });
    expect(ids(r)).toContain("market.concentration");
  });
  it("records a failing check as unverified, never as clean", async () => {
    const h = fakeHorizon({ account: account() });
    (h as any).get = async () => { throw new Error("boom"); };
    (h as any).getOrNull = async () => { throw new Error("boom"); };
    const r = await scout({ code: "FOO", issuer: ISSUER }, { horizon: h, fetchToml: tomlFail(), now: () => NOW });
    expect(r.unverified.length).toBeGreaterThanOrEqual(2);
  });
});

describe("helpers", () => {
  it("parses assets", () => {
    expect(parseAsset(`USDC:${CIRCLE}`)).toEqual({ code: "USDC", issuer: CIRCLE });
    expect(parseAsset(`USDC-${CIRCLE}`).code).toBe("USDC");
    expect(() => parseAsset("USDC:nope")).toThrow();
    expect(() => parseAsset(`TOOLONGASSETCODE:${CIRCLE}`)).toThrow();
  });
  it("normalizes confusables", () => {
    expect(normalizeCode("U5DC")).toBe(normalizeCode("USDC"));
    expect(levenshtein("kitten", "sitting")).toBe(3);
  });
  it("rejects unsafe domains (SSRF guard)", () => {
    for (const d of ["localhost", "127.0.0.1", "10.0.0.1", "a.local", "evil.com/path", "evil.com:8080", "nodot", ".x.com"]) expect(isSafeDomain(d)).toBe(false);
    expect(isSafeDomain("circle.com")).toBe(true);
  });
});
