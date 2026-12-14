import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { attest, challenge, decodePaymentHeader, requirements, verifyAttestation, verifyPayment, type X402Config } from "../src/x402.js";
import type { Horizon } from "../src/horizon.js";
import type { Report } from "../src/types.js";

const cfg: X402Config = { payTo: "GPAY", priceXlm: "1", network: "testnet", secret: "s3cret", ttlSeconds: 600 };
const ASSET = "USDC:GX";
const NOW = 1_800_000_000_000;
const HASH = "a".repeat(64);

function horizonWith(tx: any | null, ops: any[]): Horizon {
  return {
    getOrNull: async () => tx,
    get: async () => ({ _embedded: { records: ops } }),
  } as unknown as Horizon;
}
const goodTx = (expiresAt: number, asset = ASSET) => ({ successful: true, memo_type: "hash", memo: challenge(cfg, asset, expiresAt).toString("base64") });
const goodOp = { type: "payment", asset_type: "native", to: "GPAY", amount: "1.0000000" };

describe("x402 payment verification", () => {
  const req = requirements(cfg, ASSET, "http://x", NOW);
  const exp = req.accepts[0].expiresAt;
  const proof = { txHash: HASH, expiresAt: exp };

  it("returns a 402 requirement with a deterministic memo", () => {
    expect(req.accepts[0].memo).toBe(challenge(cfg, ASSET, exp).toString("hex"));
    expect(req.accepts[0].memo).toHaveLength(64);
  });
  it("accepts a correct payment", async () => {
    expect(await verifyPayment(cfg, horizonWith(goodTx(exp), [goodOp]), ASSET, proof, new Set(), NOW)).toEqual({ ok: true, txHash: HASH });
  });
  it("rejects replays", async () => {
    const r = await verifyPayment(cfg, horizonWith(goodTx(exp), [goodOp]), ASSET, proof, new Set([HASH]), NOW);
    expect(r).toEqual({ ok: false, reason: "payment already used" });
  });
  it("rejects a memo bound to a different asset", async () => {
    const r = await verifyPayment(cfg, horizonWith(goodTx(exp, "USDC:GOTHER"), [goodOp]), ASSET, proof, new Set(), NOW);
    expect(r.ok).toBe(false);
  });
  it("rejects underpayment, wrong destination, failed tx, unknown tx, expiry", async () => {
    const h = (tx: any, ops: any[]) => verifyPayment(cfg, horizonWith(tx, ops), ASSET, proof, new Set(), NOW);
    expect((await h(goodTx(exp), [{ ...goodOp, amount: "0.5" }])).ok).toBe(false);
    expect((await h(goodTx(exp), [{ ...goodOp, to: "GEVIL" }])).ok).toBe(false);
    expect((await h({ ...goodTx(exp), successful: false }, [goodOp])).ok).toBe(false);
    expect((await h(null, [])).ok).toBe(false);
    expect((await verifyPayment(cfg, horizonWith(goodTx(exp), [goodOp]), ASSET, proof, new Set(), NOW + 3_600_000)).ok).toBe(false);
  });
  it("decodes only well-formed headers", () => {
    const ok = Buffer.from(JSON.stringify(proof)).toString("base64");
    expect(decodePaymentHeader(ok)).toEqual(proof);
    expect(decodePaymentHeader("###")).toBeNull();
    expect(decodePaymentHeader(Buffer.from('{"txHash":"zz","expiresAt":1}').toString("base64"))).toBeNull();
  });
});

describe("attestation", () => {
  const report = { asset: { code: "A", issuer: "G" }, score: 50 } as unknown as Report;
  it("verifies and detects tampering", () => {
    const a = attest(report, Keypair.random());
    expect(verifyAttestation(report, a)).toBe(true);
    expect(verifyAttestation({ ...report, score: 99 } as Report, a)).toBe(false);
  });
});
