import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "../src/app.js";
import type { Horizon } from "../src/horizon.js";
import type { Report } from "../src/types.js";
import { verifyAttestation, type X402Config } from "../src/x402.js";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const ASSET = `USDC:${ISSUER}`;
const PAYER = Keypair.random().publicKey();
const PAY_TO = Keypair.random().publicKey();
const cfg: X402Config = { payTo: PAY_TO, priceXlm: "1", network: "testnet", secret: "test-secret", ttlSeconds: 600 };
const HASH = "b".repeat(64);

const fakeReport = (asset = { code: "USDC", issuer: ISSUER }): Report => ({
  asset, network: "public", checkedAt: "2026-12-15T00:00:00Z", score: 100, grade: "A", verdict: "likely-legit", summary: "ok", findings: [], unverified: [],
});

class MemUsed {
  s = new Set<string>(); saved = 0;
  has(h: string) { return this.s.has(h); } add(h: string) { this.s.add(h); return this; } delete(h: string) { return this.s.delete(h); } save() { this.saved++; }
}

/** Horizon double that accepts a payment whose memo equals `memoHex` sent by `payer`. */
const paidHorizon = (memoHex: string, payer = PAYER, delayMs = 0): Horizon => ({
  getOrNull: async () => { if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); return { successful: true, memo_type: "hash", source_account: payer, memo: Buffer.from(memoHex, "hex").toString("base64") }; },
  get: async () => ({ _embedded: { records: [{ type: "payment", asset_type: "native", to: PAY_TO, from: payer, amount: "1.0000000" }] } }),
}) as unknown as Horizon;

const servers: Array<{ close(): void }> = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function start(over: Partial<AppOptions> = {}) {
  const used = new MemUsed();
  const app = createApp({ x402: cfg, signer: Keypair.random(), used, paymentHorizon: paidHorizon(""), indexHtml: "<html>UI</html>", scout: async (a) => fakeReport(a), ...over });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  servers.push(app);
  return { base: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, used };
}
const xpay = (p: object) => ({ "x-payment": Buffer.from(JSON.stringify(p)).toString("base64") });

describe("HTTP server: free mode", () => {
  it("serves the web UI and free checks WITHOUT any PAY_TO configured", async () => {
    const { base } = await start({ x402: null });
    expect(await (await fetch(`${base}/`)).text()).toContain("UI");
    const r = await fetch(`${base}/api/free/check?asset=${ASSET}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ paid: false, score: 100, verdict: "likely-legit" });
    const health = await (await fetch(`${base}/api/health`)).json();
    expect(health).toMatchObject({ ok: true, paidEnabled: false, payTo: null });
  });
  it("disables the paid route with a clear message (503) when PAY_TO is missing", async () => {
    const { base } = await start({ x402: null });
    const r = await fetch(`${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`);
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/PAY_TO is not configured/);
  });
  it("returns 400 with a specific message for a bad asset, 404 for unknown paths", async () => {
    const { base } = await start();
    const r = await fetch(`${base}/api/free/check?asset=USDC`);
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/Missing the issuer.*colon/i);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
  it("uses the forwarded https scheme in the x402 resource only when trustProxy is on", async () => {
    const resourceOf = async (base: string) => {
      const r = await fetch(`${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`, { headers: { "x-forwarded-proto": "https" } });
      expect(r.status).toBe(402);
      return (await r.json()).accepts[0].resource as string;
    };
    expect(await resourceOf((await start({ trustProxy: true })).base)).toMatch(/^https:\/\//);
    expect(await resourceOf((await start()).base)).toMatch(/^http:\/\//);
  });
  it("pre-sign guard route: POST only, validates the body, answers with a decision", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/free/guard`)).status).toBe(405);
    const post = (body: string) => fetch(`${base}/api/free/guard`, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ xdr: "AAAA" }))).status).toBe(400);
    expect((await post(JSON.stringify({ xdr: "x".repeat(70_000) }))).status).toBe(413);
    const { Account, Asset, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
    const xdr = new TransactionBuilder(new Account(PAYER, "1"), { fee: "100", networkPassphrase: Networks.PUBLIC }).setTimeout(60)
      .addOperation(Operation.changeTrust({ asset: new Asset("USDC", PAYER) })).build().toXDR();
    const ok = await post(JSON.stringify({ xdr }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ decision: "allow", operations: 1 });
  });
  it("rate limits free checks (429)", async () => {
    const { base } = await start({ freeLimitPerMinute: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(`${base}/api/free/check?asset=${ASSET}`)).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });
  it("behind a proxy, each client gets its own bucket; 429 carries Retry-After", async () => {
    const { base } = await start({ freeLimitPerMinute: 2, trustProxy: true });
    const hit = async (ip: string) => fetch(`${base}/api/free/check?asset=${ASSET}`, { headers: { "x-forwarded-for": `${ip}, 10.0.0.1` } });
    expect([(await hit("1.1.1.1")).status, (await hit("1.1.1.1")).status]).toEqual([200, 200]);
    const limited = await hit("1.1.1.1");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await hit("2.2.2.2")).status).toBe(200);
    // Cloudflare's header wins over X-Forwarded-For.
    expect((await fetch(`${base}/api/free/check?asset=${ASSET}`, { headers: { "cf-connecting-ip": "3.3.3.3", "x-forwarded-for": "1.1.1.1" } })).status).toBe(200);
  });
  it("without trustProxy a forged X-Forwarded-For does not escape the limit", async () => {
    const { base } = await start({ freeLimitPerMinute: 1 });
    const codes: number[] = [];
    for (const ip of ["1.1.1.1", "2.2.2.2"]) codes.push((await fetch(`${base}/api/free/check?asset=${ASSET}`, { headers: { "x-forwarded-for": ip } })).status);
    expect(codes).toEqual([200, 429]);
  });
});

describe("HTTP server: standard x402 v2 route (@x402/stellar exact)", () => {
  it("answers 402 with a standard PAYMENT-REQUIRED header priced in native XLM via its Soroban contract", async () => {
    const { createStdX402, xlmContract } = await import("../src/x402std.js");
    const std = createStdX402({ network: "stellar:testnet", payTo: PAYER, priceStroops: "10000000", facilitatorSecret: Keypair.random().secret() });
    const { base } = await start({ x402std: std });
    const r = await fetch(`${base}/api/x402/check?asset=${ASSET}`);
    expect(r.status).toBe(402);
    const header = r.headers.get("payment-required");
    expect(header).toBeTruthy();
    const req = JSON.parse(Buffer.from(header!, "base64").toString("utf8"));
    expect(req.x402Version).toBe(2);
    expect(req.accepts[0]).toMatchObject({ scheme: "exact", network: "stellar:testnet", payTo: PAYER, amount: "10000000", asset: xlmContract("stellar:testnet") });
    expect(req.resource.url).toContain("/api/x402/check");
  });
  it("is disabled with a clear 503 when not configured, and validates the asset before asking for money", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/x402/check?asset=${ASSET}`)).status).toBe(503);
    const { createStdX402 } = await import("../src/x402std.js");
    const std = createStdX402({ network: "stellar:testnet", payTo: PAYER, priceStroops: "10000000", facilitatorSecret: Keypair.random().secret() });
    const b2 = (await start({ x402std: std })).base;
    expect((await fetch(`${b2}/api/x402/check?asset=USDC`)).status).toBe(400);
  });
});

describe("HTTP server: paid x402 route", () => {
  it("answers 402 with payment requirements bound to the payer", async () => {
    const { base } = await start();
    const r = await fetch(`${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`);
    expect(r.status).toBe(402);
    const body = await r.json();
    expect(body.accepts[0]).toMatchObject({ scheme: "exact", asset: "native", payTo: PAY_TO, maxAmountRequired: "1", memoType: "hash", payer: PAYER, network: "stellar-testnet" });
    expect(body.accepts[0].memo).toMatch(/^[0-9a-f]{64}$/);
    expect(body.accepts[0].nonce).toMatch(/^[0-9a-f]{32}$/);
  });
  it("requires the payer parameter", async () => {
    const { base } = await start();
    const r = await fetch(`${base}/api/v1/check?asset=${ASSET}`);
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/payer/);
  });
  it("rejects a malformed X-PAYMENT header (400)", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`, { headers: { "x-payment": "###" } })).status).toBe(400);
  });

  it("full flow: 402 -> pay -> 200 with a valid Ed25519 attestation; replay -> 402", async () => {
    const signer = Keypair.random();
    let memo = "";
    const horizon = { getOrNull: async () => ({ successful: true, memo_type: "hash", source_account: PAYER, memo: Buffer.from(memo, "hex").toString("base64") }), get: paidHorizon("").get } as unknown as Horizon;
    const { base, used } = await start({ signer, paymentHorizon: horizon });
    const url = `${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`;
    const req = (await (await fetch(url)).json()).accepts[0];
    memo = req.memo;
    const headers = xpay({ txHash: HASH, expiresAt: req.expiresAt, nonce: req.nonce });
    const ok = await fetch(url, { headers });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.payment.txHash).toBe(HASH);
    expect(verifyAttestation(body.report, body.attestation)).toBe(true);
    expect(body.attestation.publicKey).toBe(signer.publicKey());
    expect(ok.headers.get("x-payment-response")).toBeTruthy();
    expect(used.saved).toBe(1);
    const replay = await fetch(url, { headers });
    expect(replay.status).toBe(402);
    expect((await replay.json()).error).toBe("payment already used");
  });

  it("if the report fails after payment, the payment is not consumed and the same header works on retry", async () => {
    let memo = "";
    const horizon = { getOrNull: async () => ({ successful: true, memo_type: "hash", source_account: PAYER, memo: Buffer.from(memo, "hex").toString("base64") }), get: paidHorizon("").get } as unknown as Horizon;
    let fail = true;
    const { base, used } = await start({ paymentHorizon: horizon, scout: async (a) => { if (fail) throw new Error("Horizon down"); return fakeReport(a); } });
    const url = `${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`;
    const req = (await (await fetch(url)).json()).accepts[0];
    memo = req.memo;
    const headers = xpay({ txHash: HASH, expiresAt: req.expiresAt, nonce: req.nonce });
    const failed = await fetch(url, { headers });
    expect(failed.status).toBe(503);
    expect(failed.headers.get("retry-after")).toBe("10");
    expect((await failed.json()).payment).toEqual({ txHash: HASH, consumed: false });
    expect(used.has(HASH)).toBe(false);
    fail = false;
    const retry = await fetch(url, { headers });
    expect(retry.status).toBe(200);
    expect(used.has(HASH)).toBe(true);
  });

  it("records the paid report hash via the optional registry, and a registry failure does not break the response", async () => {
    for (const fail of [false, true]) {
      let memo = "";
      const recorded: any[] = [];
      const horizon = { getOrNull: async () => ({ successful: true, memo_type: "hash", source_account: PAYER, memo: Buffer.from(memo, "hex").toString("base64") }), get: paidHorizon("").get } as unknown as Horizon;
      const registry = { contractId: "CTEST", record: async (r: any) => { recorded.push(r); if (fail) throw new Error("rpc down"); return "h"; } };
      const { base } = await start({ paymentHorizon: horizon, registry });
      const url = `${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`;
      const req = (await (await fetch(url)).json()).accepts[0];
      memo = req.memo;
      const ok = await fetch(url, { headers: xpay({ txHash: HASH, expiresAt: req.expiresAt, nonce: req.nonce }) });
      expect(ok.status).toBe(200);
      expect((await ok.json()).registry).toEqual({ contractId: "CTEST", status: "submitted" });
      expect(recorded).toHaveLength(1);
    }
  });

  it("two parallel requests with the same txHash: exactly one gets the report", async () => {
    let memo = "";
    const horizon = { getOrNull: async () => { await new Promise((r) => setTimeout(r, 30)); return { successful: true, memo_type: "hash", source_account: PAYER, memo: Buffer.from(memo, "hex").toString("base64") }; }, get: paidHorizon("").get } as unknown as Horizon;
    const { base } = await start({ paymentHorizon: horizon });
    const url = `${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`;
    const req = (await (await fetch(url)).json()).accepts[0];
    memo = req.memo;
    const headers = xpay({ txHash: HASH, expiresAt: req.expiresAt, nonce: req.nonce });
    const codes = (await Promise.all(Array.from({ length: 6 }, () => fetch(url, { headers })))).map((r) => r.status).sort();
    expect(codes).toEqual([200, 402, 402, 402, 402, 402]);
  });

  it("rejects a stranger's public transaction presented for a different payer/asset", async () => {
    const OTHER = Keypair.random().publicKey();
    let memo = "";
    // the tx on chain was sent by PAYER; a thief asks for a challenge as OTHER and tries to use it
    const horizon = { getOrNull: async () => ({ successful: true, memo_type: "hash", source_account: PAYER, memo: Buffer.from(memo, "hex").toString("base64") }), get: paidHorizon("").get } as unknown as Horizon;
    const { base } = await start({ paymentHorizon: horizon });
    const url = `${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`;
    const req = (await (await fetch(url)).json()).accepts[0];
    memo = req.memo; // victim's memo, visible on chain
    const thief = await fetch(`${base}/api/v1/check?asset=GOLD:${ISSUER}&payer=${OTHER}`, { headers: xpay({ txHash: HASH, expiresAt: req.expiresAt, nonce: "0".repeat(32) }) });
    expect(thief.status).toBe(402);
  });

  it("a failed verification releases the hash so the real payment can still be redeemed", async () => {
    let memo = "wrong";
    const horizon = { getOrNull: async () => ({ successful: true, memo_type: "hash", source_account: PAYER, memo: Buffer.from(memo.padEnd(64, "0").slice(0, 64), "hex").toString("base64") }), get: paidHorizon("").get } as unknown as Horizon;
    const { base, used } = await start({ paymentHorizon: horizon });
    const url = `${base}/api/v1/check?asset=${ASSET}&payer=${PAYER}`;
    const req = (await (await fetch(url)).json()).accepts[0];
    const headers = xpay({ txHash: HASH, expiresAt: req.expiresAt, nonce: req.nonce });
    expect((await fetch(url, { headers })).status).toBe(402);
    expect(used.has(HASH)).toBe(false);
    memo = req.memo;
    expect((await fetch(url, { headers })).status).toBe(200);
  });
});
