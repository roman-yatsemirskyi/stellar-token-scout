import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import type { Horizon } from "./horizon.js";
import type { Report } from "./types.js";

/**
 * x402-style machine payments on Stellar.
 *
 * Flow: request without payment -> HTTP 402 + payment requirements -> client sends a Stellar
 * payment whose memo is the server-issued challenge -> retries with `X-PAYMENT` (base64 JSON
 * {txHash, expiresAt, nonce}) -> server verifies the transaction on Horizon and returns the report.
 *
 * The challenge is stateless but bound to the payer: HMAC(secret, asset|payer|nonce|expiresAt), carried
 * in a 32-byte hash memo. The random nonce travels only in the 402 response and the X-PAYMENT header,
 * never on-chain, and the payer is the transaction's own source account. Someone who merely sees a
 * stranger's public transaction therefore cannot reconstruct a valid proof for it (the nonce is
 * unguessable and cannot be brute-forced like an expiry timestamp could).
 */
export interface X402Config {
  payTo: string;
  /** Price in XLM, as a decimal string with at most 7 decimals. */
  priceXlm: string;
  network: "testnet" | "public";
  secret: string;
  ttlSeconds: number;
}

export interface PaymentRequirements {
  x402Version: 1;
  error: string;
  accepts: Array<{
    scheme: "exact";
    network: string;
    asset: "native";
    maxAmountRequired: string;
    payTo: string;
    resource: string;
    memoType: "hash";
    /** The Stellar account that must send the payment; the challenge is bound to it. */
    payer: string;
    /** Random value bound into the memo; send it back in X-PAYMENT. */
    nonce: string;
    /** Hex of the 32-byte hash that must be set as the transaction memo. */
    memo: string;
    expiresAt: number;
    description: string;
  }>;
}

export const challenge = (cfg: X402Config, asset: string, payer: string, nonce: string, expiresAt: number): Buffer =>
  createHmac("sha256", cfg.secret).update(`${asset}|${payer}|${nonce}|${expiresAt}`).digest();

export function requirements(cfg: X402Config, asset: string, resource: string, payer: string, now = Date.now(), nonce = randomBytes(16).toString("hex")): PaymentRequirements {
  const expiresAt = Math.floor(now / 1000) + cfg.ttlSeconds;
  return {
    x402Version: 1,
    error: "Payment required",
    accepts: [{
      scheme: "exact", network: `stellar-${cfg.network}`, asset: "native",
      maxAmountRequired: cfg.priceXlm, payTo: cfg.payTo, resource,
      memoType: "hash", payer, nonce, memo: challenge(cfg, asset, payer, nonce, expiresAt).toString("hex"), expiresAt,
      description: "Full signed Stellar Token Scout report for one asset",
    }],
  };
}

export interface PaymentProof { txHash: string; expiresAt: number; nonce: string }

export function decodePaymentHeader(h: string): PaymentProof | null {
  try {
    const p = JSON.parse(Buffer.from(h, "base64").toString("utf8"));
    if (typeof p.txHash === "string" && /^[0-9a-f]{64}$/i.test(p.txHash) && Number.isInteger(p.expiresAt) && typeof p.nonce === "string" && /^[0-9a-f]{32}$/i.test(p.nonce)) return { txHash: p.txHash, expiresAt: p.expiresAt, nonce: p.nonce.toLowerCase() };
  } catch { /* fallthrough */ }
  return null;
}

const toStroops = (x: string): bigint => {
  const [i, f = ""] = x.split(".");
  return BigInt(i) * 10_000_000n + BigInt((f + "0000000").slice(0, 7));
};

interface HorizonTx { successful: boolean; memo_type: string; memo?: string; source_account?: string }
interface HorizonOp { type: string; asset_type?: string; to?: string; from?: string; amount: string }

export type VerifyResult = { ok: true; txHash: string } | { ok: false; reason: string };

/** Verifies on Horizon that the proof transaction paid the required amount to payTo with the right memo. */
export async function verifyPayment(
  cfg: X402Config, horizon: Horizon, asset: string, proof: PaymentProof, used: { has(h: string): boolean }, now = Date.now(),
): Promise<VerifyResult> {
  const hash = proof.txHash.toLowerCase();
  if (used.has(hash)) return { ok: false, reason: "payment already used" };
  const grace = 60; // the tx may land slightly after the challenge expired
  if (Math.floor(now / 1000) > proof.expiresAt + cfg.ttlSeconds + grace) return { ok: false, reason: "challenge expired" };
  const tx = await horizon.getOrNull<HorizonTx>(`/transactions/${hash}`);
  if (!tx) return { ok: false, reason: "transaction not found on Horizon" };
  if (!tx.successful) return { ok: false, reason: "transaction failed" };
  if (tx.memo_type !== "hash" || typeof tx.memo !== "string") return { ok: false, reason: "memo is not a hash memo" };
  const payer = tx.source_account;
  if (typeof payer !== "string") return { ok: false, reason: "transaction has no source account" };
  const expected = challenge(cfg, asset, payer, proof.nonce, proof.expiresAt);
  const memo = Buffer.from(tx.memo, "base64");
  if (memo.length !== 32 || !timingSafeEqual(memo, expected)) return { ok: false, reason: "memo does not match a challenge issued to this payer for this asset" };
  const ops = (await horizon.get(`/transactions/${hash}/operations`))._embedded.records as HorizonOp[];
  const need = toStroops(cfg.priceXlm);
  const paid = ops.some((o) => o.type === "payment" && o.asset_type === "native" && o.to === cfg.payTo && (o.from ?? payer) === payer && toStroops(o.amount) >= need);
  if (!paid) return { ok: false, reason: `no native payment of at least ${cfg.priceXlm} XLM to ${cfg.payTo}` };
  return { ok: true, txHash: hash };
}

/**
 * Atomic check-and-reserve: the tx hash is added to `used` synchronously, BEFORE any await, so two
 * concurrent requests carrying the same payment cannot both pass. The reservation is rolled back if
 * verification fails or throws; it is kept only for a verified payment.
 */
export async function claimPayment(
  cfg: X402Config, horizon: Horizon, asset: string, proof: PaymentProof, used: { has(h: string): boolean; add(h: string): unknown; delete(h: string): unknown }, now = Date.now(),
): Promise<VerifyResult> {
  const hash = proof.txHash.toLowerCase();
  if (used.has(hash)) return { ok: false, reason: "payment already used" };
  used.add(hash);
  try {
    const r = await verifyPayment(cfg, horizon, asset, proof, { has: () => false }, now);
    if (!r.ok) used.delete(hash);
    return r;
  } catch (e) {
    used.delete(hash);
    throw e;
  }
}

/** Ed25519 attestation over the SHA-256 of the canonical report JSON, signed with a Stellar key. */
export function attest(report: Report, signer: Keypair) {
  const digest = createHash("sha256").update(JSON.stringify(report)).digest();
  return { alg: "ed25519", publicKey: signer.publicKey(), sha256: digest.toString("hex"), signature: Buffer.from(signer.sign(digest)).toString("base64") };
}

export function verifyAttestation(report: Report, a: { publicKey: string; sha256: string; signature: string }): boolean {
  const digest = createHash("sha256").update(JSON.stringify(report)).digest();
  return digest.toString("hex") === a.sha256 && Keypair.fromPublicKey(a.publicKey).verify(digest, Buffer.from(a.signature, "base64"));
}
