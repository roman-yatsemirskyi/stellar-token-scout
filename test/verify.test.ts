import { Keypair } from "@stellar/stellar-sdk";
import { listen } from "./listen.js";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, readVerifySample } from "../src/app.js";
import type { Report } from "../src/types.js";
import { attest } from "../src/x402.js";
import { verifyReport, type OnChainRecord } from "../src/verify.js";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const report: Report = {
  asset: { code: "USDC", issuer: ISSUER }, network: "public", checkedAt: "2026-12-20T00:00:00Z", score: 100, grade: "A",
  verdict: "likely-legit", summary: "ok", findings: [], unverified: [],
};
const signer = Keypair.random();
const rec = (over: Partial<OnChainRecord> = {}): OnChainRecord => ({
  asset_code: "USDC", issuer: ISSUER, score: 100, verdict: "likely_legit", attester: signer.publicKey(), ledger: 123, timestamp: 1_766_000_000, ...over,
});

describe("report verification", () => {
  it("a genuine report is VALID: unmodified, signed by a trusted key, recorded on-chain", async () => {
    const r = await verifyReport({ report, attestation: attest(report, signer) }, { trusted: [signer.publicKey()], lookup: async () => rec(), contractId: "C1" });
    expect(r.valid).toBe(true);
    expect(r.summary).toMatch(/^VALID: .*recorded on-chain/);
    expect(r.checks.map((c) => c.ok)).toEqual([true, true, true, true]);
  });

  it("a report edited after signing is INVALID (score raised from 10 to 100)", async () => {
    const a = attest({ ...report, score: 10, verdict: "likely-scam" }, signer);
    const r = await verifyReport({ report, attestation: a }, { trusted: [signer.publicKey()] });
    expect(r.valid).toBe(false);
    expect(r.summary).toMatch(/modified after it was signed/);
  });

  it("a report validly signed by someone else's key is NOT TRUSTED", async () => {
    const other = Keypair.random();
    const r = await verifyReport({ report, attestation: attest(report, other) }, { trusted: [signer.publicKey()] });
    expect(r.valid).toBe(false);
    expect(r.summary).toMatch(/^NOT TRUSTED/);
  });

  it("a forged signature is INVALID", async () => {
    const a = { ...attest(report, signer), signature: Buffer.alloc(64, 7).toString("base64") };
    const r = await verifyReport({ report, attestation: a }, { trusted: [signer.publicKey()] });
    expect(r.summary).toMatch(/signature does not match/);
  });

  it("an on-chain record that contradicts the report makes it INVALID; a missing or unreadable record does not", async () => {
    const a = attest(report, signer);
    const bad = await verifyReport({ report, attestation: a }, { trusted: [signer.publicKey()], lookup: async () => rec({ score: 40 }) });
    expect(bad.valid).toBe(false);
    expect(bad.summary).toMatch(/contradicts/);
    const missing = await verifyReport({ report, attestation: a }, { trusted: [signer.publicKey()], lookup: async () => null });
    expect(missing.valid).toBe(true);
    expect(missing.checks[3]).toMatchObject({ ok: false, name: "Recorded on-chain" });
    const down = await verifyReport({ report, attestation: a }, { trusted: [signer.publicKey()], lookup: async () => { throw new Error("rpc down"); } });
    expect(down.valid).toBe(true);
    expect(down.checks[3]).toMatchObject({ ok: null });
  });

  it("rejects input without report and attestation", async () => {
    await expect(verifyReport({} as never, { trusted: [] })).rejects.toThrow(/must contain "report" and "attestation"/);
  });
});

describe("verify routes", () => {
  const servers: Array<{ close(): void }> = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); });

  it("POST /api/verify trusts the server's own key by default; GET /verify serves the page", async () => {
    const app = createApp({ signer, used: { has: () => false, add: () => undefined, delete: () => true, save: () => undefined } as never, indexHtml: "<html>UI</html>", verifyHtml: "<html>VERIFY</html>", scout: async () => report });
    const base = await listen(app);
    servers.push(app);
    expect(await (await fetch(`${base}/verify`)).text()).toContain("VERIFY");
    expect((await fetch(`${base}/api/verify`)).status).toBe(405);
    const post = (body: string) => fetch(`${base}/api/verify`, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect((await post("not json")).status).toBe(400);
    expect((await post("{}")).status).toBe(400);
    const ok = await (await post(JSON.stringify({ report, attestation: attest(report, signer) }))).json();
    expect(ok).toMatchObject({ valid: true });
    const foreign = await (await post(JSON.stringify({ report, attestation: attest(report, Keypair.random()) }))).json();
    expect(foreign.summary).toMatch(/^NOT TRUSTED/);
  });

  it("the shipped sample (a real paid report) verifies offline, is served at /api/verify/sample, and fails once its score is changed", async () => {
    const sample = JSON.parse(readVerifySample(process.cwd())());
    const trusted = ["GBWJO4YPXNEP5W45TILH2DW3BRXAQPG2JOC2F2B7K2EJRZ2JFFYGHNG2"];
    expect((await verifyReport(sample, { trusted })).valid).toBe(true);
    const bad = structuredClone(sample); bad.report.score = 100;
    expect((await verifyReport(bad, { trusted })).summary).toMatch(/^INVALID/);
    const badOnChain = await verifyReport(bad, { trusted, lookup: async () => null, contractId: "C" });
    expect(badOnChain.checks.find((c) => c.name === "Recorded on-chain")?.detail).toMatch(/no longer matches/);
    const app = createApp({ signer, used: { has: () => false, add: () => undefined, delete: () => true, save: () => undefined } as never, indexHtml: "x", verifySample: readVerifySample(process.cwd()), scout: async () => report });
    const base = await listen(app);
    servers.push(app);
    expect((await (await fetch(`${base}/api/verify/sample`)).json()).attestation.sha256).toBe(sample.attestation.sha256);
  });
});
