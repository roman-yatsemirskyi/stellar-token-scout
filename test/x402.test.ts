import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { attest, challenge, claimPayment, decodePaymentHeader, requirements, verifyAttestation, verifyPayment, type X402Config } from "../src/x402.js";
import type { Horizon } from "../src/horizon.js";
import type { Report } from "../src/types.js";

const cfg: X402Config = { payTo: "GPAY", priceXlm: "1", network: "testnet", secret: "s3cret", ttlSeconds: 600 };
const ASSET = "USDC:GX";
const NOW = 1_800_000_000_000;
const HASH = "a".repeat(64);
const PAYER = Keypair.random().publicKey();
const NONCE = "0123456789abcdef0123456789abcdef";

function horizonWith(tx: any | null, ops: any[]): Horizon {
  return {
    getOrNull: async () => tx,
    get: async () => ({ _embedded: { records: ops } }),
  } as unknown as Horizon;
}
const goodTx = (expiresAt: number, asset = ASSET, payer = PAYER, nonce = NONCE) =>
  ({ successful: true, memo_type: "hash", source_account: payer, memo: challenge(cfg, asset, payer, nonce, expiresAt).toString("base64") });
const goodOp = { type: "payment", asset_type: "native", to: "GPAY", from: PAYER, amount: "1.0000000" };

describe("x402 payment verification", () => {
  const req = requirements(cfg, ASSET, "http://x", PAYER, NOW, NONCE);
  const exp = req.accepts[0].expiresAt;
  const proof = { txHash: HASH, expiresAt: exp, nonce: NONCE };

  it("returns a 402 requirement with a deterministic memo", () => {
    expect(req.accepts[0].memo).toBe(challenge(cfg, ASSET, PAYER, NONCE, exp).toString("hex"));
    expect(req.accepts[0].payer).toBe(PAYER);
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
    expect(decodePaymentHeader(Buffer.from(JSON.stringify({ txHash: HASH, expiresAt: 1 })).toString("base64"))).toBeNull(); // nonce is mandatory
    expect(decodePaymentHeader(Buffer.from('{"txHash":"zz","expiresAt":1,"nonce":"x"}').toString("base64"))).toBeNull();
  });
});

describe("challenge is bound to the payer (no reuse of strangers' public transactions)", () => {
  const exp = Math.floor(NOW / 1000) + 600;
  const victimTx = goodTx(exp); // a real, public, successful payment made by PAYER with their own nonce
  const ATTACKER = Keypair.random().publicKey();

  it("cannot be replayed by brute-forcing expiresAt (the old attack on asset|expiresAt)", async () => {
    const h = horizonWith(victimTx, [goodOp]);
    for (let e = exp - 700; e <= exp + 700; e++) {
      // attacker does not know the nonce: tries guessed ones for every expiry in the window
      const r = await verifyPayment(cfg, h, ASSET, { txHash: HASH, expiresAt: e, nonce: "f".repeat(32) }, new Set(), NOW);
      expect(r.ok, `expiresAt=${e}`).toBe(false);
    }
  });
  it("is useless for another asset even with the right nonce and expiry", async () => {
    expect((await verifyPayment(cfg, horizonWith(victimTx, [goodOp]), "USDC:GOTHER", { txHash: HASH, expiresAt: exp, nonce: NONCE }, new Set(), NOW)).ok).toBe(false);
  });
  it("rejects a memo issued to a different payer than the transaction's source account", async () => {
    const tx = { ...goodTx(exp, ASSET, ATTACKER), source_account: PAYER }; // memo was minted for ATTACKER but PAYER sent it
    expect((await verifyPayment(cfg, horizonWith(tx, [goodOp]), ASSET, proof(), new Set(), NOW)).ok).toBe(false);
  });
  it("rejects a payment op whose source is not the payer", async () => {
    expect((await verifyPayment(cfg, horizonWith(victimTx, [{ ...goodOp, from: ATTACKER }]), ASSET, proof(), new Set(), NOW)).ok).toBe(false);
  });
  it("accepts the legitimate payer with the right nonce", async () => {
    expect((await verifyPayment(cfg, horizonWith(victimTx, [goodOp]), ASSET, proof(), new Set(), NOW)).ok).toBe(true);
  });
  function proof() { return { txHash: HASH, expiresAt: exp, nonce: NONCE }; }
});

describe("claimPayment (atomic replay protection)", () => {
  const exp = Math.floor(NOW / 1000) + 600;
  const proof = { txHash: HASH, expiresAt: exp, nonce: NONCE };
  it("lets exactly one of N concurrent requests with the same txHash through", async () => {
    // Slow Horizon: every request is suspended at an await while the others arrive.
    const slow = { getOrNull: async () => { await new Promise((r) => setTimeout(r, 20)); return goodTx(exp); }, get: async () => ({ _embedded: { records: [goodOp] } }) } as unknown as Horizon;
    const used = new Set<string>();
    const results = await Promise.all(Array.from({ length: 8 }, () => claimPayment(cfg, slow, ASSET, proof, used, NOW)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "payment already used")).toHaveLength(7);
    expect(used.has(HASH)).toBe(true);
  });
  it("rolls the reservation back when verification fails, so the real payer can retry", async () => {
    const used = new Set<string>();
    expect((await claimPayment(cfg, horizonWith(null, []), ASSET, proof, used, NOW)).ok).toBe(false);
    expect(used.has(HASH)).toBe(false);
    expect((await claimPayment(cfg, horizonWith(goodTx(exp), [goodOp]), ASSET, proof, used, NOW)).ok).toBe(true);
  });
  it("rolls back when Horizon throws", async () => {
    const used = new Set<string>();
    const boom = { getOrNull: async () => { throw new Error("horizon down"); } } as unknown as Horizon;
    await expect(claimPayment(cfg, boom, ASSET, proof, used, NOW)).rejects.toThrow("horizon down");
    expect(used.has(HASH)).toBe(false);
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
