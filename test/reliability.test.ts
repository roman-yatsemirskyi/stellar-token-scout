import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Horizon, HorizonError } from "../src/horizon.js";
import { parseAsset, scout } from "../src/scout.js";
import { RateLimiter, UsedStore } from "../src/store.js";
import { KNOWN_ASSETS } from "../src/known.js";
import { account, fakeHorizon, ISSUER, tomlFail } from "./fixtures.js";

const NOW = new Date("2026-12-14T00:00:00Z");
const healthy = { accounts: { authorized: 2500 }, num_liquidity_pools: 3, num_claimable_balances: 0 };
const ids = (r: { findings: { id: string }[] }) => r.findings.map((f) => f.id);

describe("exit simulation: network failure is not a scam signal", () => {
  it("429 on /paths/strict-send goes to unverified, NOT market.no_exit", async () => {
    const h = fakeHorizon({ account: account(), asset: healthy, pathError: new HorizonError(429, "Horizon 429") });
    const r = await scout({ code: "FOO", issuer: ISSUER }, { horizon: h, fetchToml: tomlFail(), now: () => NOW });
    expect(ids(r)).not.toContain("market.no_exit");
    expect(ids(r)).not.toContain("market.exit"); // and it is not counted as clean either
    expect(r.unverified.join("\n")).toMatch(/market: exit simulation could not run/);
  });
  it("a plain network error behaves the same", async () => {
    const h = fakeHorizon({ account: account(), asset: healthy, pathError: new TypeError("fetch failed") });
    const r = await scout({ code: "FOO", issuer: ISSUER }, { horizon: h, fetchToml: tomlFail(), now: () => NOW });
    expect(ids(r)).not.toContain("market.no_exit");
    expect(r.unverified.join()).toMatch(/fetch failed/);
  });
  it("a genuine empty answer from Horizon still counts as no exit", async () => {
    const h = fakeHorizon({ account: account(), asset: { accounts: { authorized: 3 } }, path: null });
    expect(ids(await scout({ code: "FOO", issuer: ISSUER }, { horizon: h, fetchToml: tomlFail(), now: () => NOW }))).toContain("market.no_exit");
  });
});

describe("Horizon client retries", () => {
  const res = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  const make = (seq: Array<Response | Error>, retries = 3) => {
    const calls: number[] = [], sleeps: number[] = [];
    const fetchImpl = (async () => { calls.push(1); const x = seq.shift()!; if (x instanceof Error) throw x; return x; }) as unknown as typeof fetch;
    return { h: new Horizon("http://h", { fetchImpl, retries, baseDelayMs: 100, sleep: async (ms) => { sleeps.push(ms); } }), calls, sleeps };
  };
  it("retries 429 and 5xx with growing backoff, then succeeds", async () => {
    const { h, calls, sleeps } = make([res(429), res(503), res(200, { ok: 1 })]);
    expect(await h.get("/x")).toEqual({ ok: 1 });
    expect(calls).toHaveLength(3);
    expect(sleeps[1]).toBeGreaterThan(sleeps[0]);
  });
  it("retries network errors", async () => {
    const { h, calls } = make([new TypeError("fetch failed"), res(200, { ok: 2 })]);
    expect(await h.get("/x")).toEqual({ ok: 2 });
    expect(calls).toHaveLength(2);
  });
  it("honors Retry-After", async () => {
    const { h, sleeps } = make([res(429, {}, { "retry-after": "2" }), res(200, {})]);
    await h.get("/x");
    expect(sleeps[0]).toBe(2000);
  });
  it("gives up after retries+1 attempts with the last error", async () => {
    const { h, calls } = make([res(500), res(500), res(502)], 2);
    await expect(h.get("/x")).rejects.toMatchObject({ status: 502 });
    expect(calls).toHaveLength(3);
  });
  it("does not retry 404 (getOrNull -> null) or other 4xx", async () => {
    const a = make([res(404)]);
    expect(await a.h.getOrNull("/x")).toBeNull();
    expect(a.calls).toHaveLength(1);
    const b = make([res(400)]);
    await expect(b.h.get("/x")).rejects.toMatchObject({ status: 400 });
    expect(b.calls).toHaveLength(1);
  });
});

describe("persistence and rate-limit hygiene", () => {
  it("creates the data directory on startup", () => {
    const dir = mkdtempSync(join(tmpdir(), "scout-"));
    const file = join(dir, "data", "nested", "used.json");
    const warnings: string[] = [];
    const s = new UsedStore(file, (m) => warnings.push(m));
    s.add("abc"); s.save();
    expect(warnings).toEqual([]);
    expect(s.persistent).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(["abc"]);
    expect(new UsedStore(file).has("abc")).toBe(true); // survives restart
    rmSync(dir, { recursive: true });
  });
  it("warns loudly (not silently) when persistence is unavailable", () => {
    const dir = mkdtempSync(join(tmpdir(), "scout-"));
    const blocker = join(dir, "blocker"); writeFileSync(blocker, "x"); // a FILE where a directory is needed
    const warnings: string[] = [];
    const s = new UsedStore(join(blocker, "used.json"), (m) => warnings.push(m));
    expect(s.persistent).toBe(false);
    expect(warnings.join()).toMatch(/MEMORY-ONLY/);
    s.add("h"); s.save();
    expect(warnings.length).toBeGreaterThanOrEqual(2); // also warns on save failure
    expect(existsSync(join(blocker, "used.json"))).toBe(false);
    rmSync(dir, { recursive: true });
  });
  it("rate limiter enforces the limit and sweeps stale keys", () => {
    const rl = new RateLimiter(60_000, 1000);
    for (let i = 0; i < 500; i++) rl.limited(`ip${i}`, 20, 1_000);
    expect(rl.size).toBe(500);
    rl.limited("fresh", 20, 1_000 + 61_000); // later request triggers a sweep
    expect(rl.size).toBe(1);
    let over = false;
    for (let i = 0; i < 21; i++) over = rl.limited("a", 20, 200_000);
    expect(over).toBe(true);
  });
  it("rate limiter map is capped under a key flood", () => {
    const rl = new RateLimiter(60_000, 100);
    for (let i = 0; i < 1000; i++) rl.limited(`ip${i}`, 20, 5_000);
    expect(rl.size).toBeLessThanOrEqual(100);
  });
});

describe("registry", () => {
  it("is well-formed and larger than the original five", () => {
    expect(KNOWN_ASSETS.length).toBeGreaterThanOrEqual(25);
    for (const k of KNOWN_ASSETS) { expect(k.issuer).toMatch(/^G[A-Z2-7]{55}$/); expect(k.domain).toMatch(/\./); }
    expect(new Set(KNOWN_ASSETS.map((k) => `${k.code}:${k.issuer}`)).size).toBe(KNOWN_ASSETS.length);
  });
  it("a fake EURC is flagged (shared-code assets are high, not critical) and a registered second issuer is official", async () => {
    const fake = await scout({ code: "EURC", issuer: ISSUER }, { horizon: fakeHorizon({ account: account(), asset: null }), fetchToml: tomlFail(), now: () => NOW });
    expect(fake.findings.find((f) => f.id === "known.impersonation")?.severity).toBe("high");
    const mykobo = KNOWN_ASSETS.find((k) => k.code === "EURC" && k.domain === "mykobo.co")!;
    const real = await scout({ code: "EURC", issuer: mykobo.issuer }, { horizon: fakeHorizon({ account: account({ home_domain: "mykobo.co" }), asset: healthy, path: 5 }), fetchToml: tomlFail(), now: () => NOW });
    expect(ids(real)).toContain("known.official");
  });
  it("USDT is not a false-positive look-alike of the many 4-letter USD* tickers", async () => {
    const r = await scout({ code: "USDT", issuer: ISSUER }, { horizon: fakeHorizon({ account: account(), asset: null }), fetchToml: tomlFail(), now: () => NOW });
    expect(ids(r)).not.toContain("known.lookalike");
  });
});


describe("parseAsset input formats and error messages", () => {
  const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  it("accepts colon, space and dash forms", () => {
    for (const s of [`USDC:${CIRCLE}`, `USDC ${CIRCLE}`, `  USDC   ${CIRCLE}  `, `USDC-${CIRCLE}`]) expect(parseAsset(s)).toEqual({ code: "USDC", issuer: CIRCLE });
  });
  it.each([
    ["", /No asset given/],
    ["USDC", /Missing the issuer.*colon/],
    [CIRCLE, /Only an issuer was given/],
    ["US$DC:" + CIRCLE, /Invalid asset code "US\$DC"/],
    ["TOOLONGASSETCODE:" + CIRCLE, /Invalid asset code/],
    ["USDC:", /Issuer is empty/],
    ["USDC:XA5ZSE", /starts with "G"/],
    ["USDC:GA5ZSE", /expected 56 characters, got 6/],
    ["USDC:" + CIRCLE.slice(0, 55) + "1", /not valid in a Stellar address/],
    ["USDC:" + CIRCLE.slice(0, 55) + "A", /checksum/],
    ["USDC:" + CIRCLE + ":x", /exactly one code and one issuer/],
    ["!!!", /Missing separator/],
  ])("explains %j", (input, msg) => expect(() => parseAsset(input)).toThrow(msg));
});

describe("CLI", () => {
  it("reports a concrete error and exits 2 on bad input (no network needed)", () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "USDC", "GBAD"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Invalid issuer: expected 56 characters, got 4/);
  });
});
