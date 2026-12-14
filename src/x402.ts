import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import type { Horizon } from "./horizon.js";
import type { Report } from "./types.js";

/**
 * x402-style machine payments on Stellar.
 *
 * Flow: request without payment -> HTTP 402 + payment requirements -> client sends a Stellar
 * payment whose memo is the server-issued challenge -> retries with `X-PAYMENT` (base64 JSON
 * {txHash, expiresAt}) -> server verifies the transaction on Horizon and returns the report.
 * The challenge is stateless: HMAC(secret, asset|expiresAt), carried in a 32-byte hash memo.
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
    /** Hex of the 32-byte hash that must be set as the transaction memo. */
    memo: string;
    expiresAt: number;
    description: string;
  }>;
}

export const challenge = (cfg: X402Config, asset: string, expiresAt: number): Buffer =>
  createHmac("sha256", cfg.secret).update(`${asset}|${expiresAt}`).digest();

export function requirements(cfg: X402Config, asset: string, resource: string, now = Date.now()): PaymentRequirements {
  const expiresAt = Math.floor(now / 1000) + cfg.ttlSeconds;
  return {
    x402Version: 1,
    error: "Payment required",
    accepts: [{
      scheme: "exact", network: `stellar-${cfg.network}`, asset: "native",
      maxAmountRequired: cfg.priceXlm, payTo: cfg.payTo, resource,
      memoType: "hash", memo: challenge(cfg, asset, expiresAt).toString("hex"), expiresAt,
      description: "Full signed Stellar Token Scout report for one asset",
    }],
  };
}

export interface PaymentProof { txHash: string; expiresAt: number }

export function decodePaymentHeader(h: string): PaymentProof | null {
  try {
    const p = JSON.parse(Buffer.from(h, "base64").toString("utf8"));
    if (typeof p.txHash === "string" && /^[0-9a-f]{64}$/i.test(p.txHash) && Number.isInteger(p.expiresAt)) return p;
  } catch { /* fallthrough */ }
  return null;
}

const toStroops = (x: string): bigint => {
  const [i, f = ""] = x.split(".");
  return BigInt(i) * 10_000_000n + BigInt((f + "0000000").slice(0, 7));
};

export type VerifyResult = { ok: true; txHash: string } | { ok: false; reason: string };

/** Verifies on Horizon that the proof transaction paid the required amount to payTo with the right memo. */
export async function verifyPayment(
  cfg: X402Config, horizon: Horizon, asset: string, proof: PaymentProof, used: { has(h: string): boolean }, now = Date.now(),
): Promise<VerifyResult> {
  const hash = proof.txHash.toLowerCase();
  if (used.has(hash)) return { ok: false, reason: "payment already used" };
  const grace = 60; // the tx may land slightly after the challenge expired
  if (Math.floor(now / 1000) > proof.expiresAt + cfg.ttlSeconds + grace) return { ok: false, reason: "challenge expired" };
  const expected = challenge(cfg, asset, proof.expiresAt);
  const tx = await horizon.getOrNull(`/transactions/${hash}`);
  if (!tx) return { ok: false, reason: "transaction not found on Horizon" };
  if (!tx.successful) return { ok: false, reason: "transaction failed" };
  if (tx.memo_type !== "hash") return { ok: false, reason: "memo is not a hash memo" };
  const memo = Buffer.from(tx.memo, "base64");
  if (memo.length !== 32 || !timingSafeEqual(memo, expected)) return { ok: false, reason: "memo does not match this request's challenge" };
  const ops = (await horizon.get(`/transactions/${hash}/operations`))._embedded.records as any[];
  const need = toStroops(cfg.priceXlm);
  const paid = ops.some((o) => o.type === "payment" && o.asset_type === "native" && o.to === cfg.payTo && toStroops(o.amount) >= need);
  if (!paid) return { ok: false, reason: `no native payment of at least ${cfg.priceXlm} XLM to ${cfg.payTo}` };
  return { ok: true, txHash: hash };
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
