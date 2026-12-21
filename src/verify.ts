import { Account, Contract, Keypair, StrKey, TransactionBuilder, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import type { Report } from "./types.js";
import { toSymbol, type RegistryConfig } from "./registry.js";

/**
 * Independent verification of a paid report: anyone can paste the JSON the paid route returned and learn
 * whether (1) the report is unmodified, (2) it was signed by the key in the attestation, (3) that key is a
 * trusted Token Scout attester, and (4) the same hash, score and verdict are recorded on-chain in the Soroban
 * attestation registry by that attester.
 */
export interface Attestation { alg?: string; publicKey: string; sha256: string; signature: string }
export interface OnChainRecord { asset_code: string; issuer: string; score: number; verdict: string; attester: string; ledger: number; timestamp: number }
export interface VerifyCheck { name: string; ok: boolean | null; detail: string }
export interface VerifyResult { valid: boolean; summary: string; sha256: string; checks: VerifyCheck[]; onChain: OnChainRecord | null }

export interface VerifyOptions {
  /** Attester keys this service vouches for (its own signing key, plus ATTESTERS from the environment). */
  trusted: string[];
  /** Reads the registry; null when the hash is not recorded. Omit to skip the on-chain check. */
  lookup?: (hash: Buffer) => Promise<OnChainRecord | null>;
  contractId?: string;
}

export const digestOf = (report: unknown) => createHash("sha256").update(JSON.stringify(report)).digest();

export async function verifyReport(input: { report?: unknown; attestation?: Partial<Attestation> }, opts: VerifyOptions): Promise<VerifyResult> {
  const { report, attestation: a } = input ?? {};
  if (!report || typeof report !== "object" || !a || typeof a !== "object") throw new Error("Paste the whole JSON returned by the paid route: it must contain \"report\" and \"attestation\".");
  const digest = digestOf(report);
  const sha = digest.toString("hex");
  const checks: VerifyCheck[] = [];

  const hashOk = typeof a.sha256 === "string" && a.sha256.toLowerCase() === sha;
  checks.push({ name: "Report unmodified", ok: hashOk, detail: hashOk ? `SHA-256 of the report is ${sha}, as attested.` : `The report hashes to ${sha} but the attestation says ${a.sha256 ?? "nothing"}: the report was changed after signing.` });

  let sigOk = false;
  if (typeof a.publicKey === "string" && StrKey.isValidEd25519PublicKey(a.publicKey) && typeof a.signature === "string") {
    try { sigOk = Keypair.fromPublicKey(a.publicKey).verify(digest, Buffer.from(a.signature, "base64")); } catch { sigOk = false; }
  }
  checks.push({ name: "Signature valid", ok: sigOk, detail: sigOk ? `Ed25519 signature by ${a.publicKey} is valid for this report.` : "The Ed25519 signature does not match this report and public key." });

  const trusted = typeof a.publicKey === "string" && opts.trusted.includes(a.publicKey);
  checks.push({ name: "Trusted attester", ok: trusted, detail: trusted ? `${a.publicKey} is a Token Scout attestation key.` : `${a.publicKey ?? "The signer"} is not a Token Scout attestation key (trusted: ${opts.trusted.join(", ")}). Anyone can sign a report; only these keys speak for Token Scout.` });

  let onChain: OnChainRecord | null = null;
  if (opts.lookup) {
    try {
      onChain = await opts.lookup(digest);
      if (!onChain) {
        checks.push({ name: "Recorded on-chain", ok: false, detail: hashOk
          ? `No record for this hash in Soroban contract ${opts.contractId}. Records are written a few seconds after the report is issued; try again shortly.`
          : `No record for this report's hash in Soroban contract ${opts.contractId}: genuine reports are recorded under their own hash, and this report no longer matches the one that was signed.` });
      } else {
        const r = report as Report;
        const same = onChain.score === r.score && onChain.verdict === toSymbol(String(r.verdict)) && onChain.attester === a.publicKey;
        checks.push({ name: "Recorded on-chain", ok: same, detail: same
          ? `Soroban contract ${opts.contractId} holds this hash: ${onChain.asset_code} score ${onChain.score}, ${onChain.verdict}, attester ${onChain.attester}, ledger ${onChain.ledger} (${new Date(onChain.timestamp * 1000).toISOString()}).`
          : `The on-chain record for this hash does not match the report (score ${onChain.score}, verdict ${onChain.verdict}, attester ${onChain.attester}).` });
      }
    } catch (e) {
      checks.push({ name: "Recorded on-chain", ok: null, detail: `Could not read the registry: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  const core = hashOk && sigOk && trusted;
  const chainBad = checks.some((c) => c.name === "Recorded on-chain" && c.ok === false && onChain !== null);
  const valid = core && !chainBad;
  const summary = !hashOk ? "INVALID: the report was modified after it was signed."
    : !sigOk ? "INVALID: the signature does not match."
    : !trusted ? "NOT TRUSTED: validly signed, but not by a Token Scout attestation key."
    : chainBad ? "INVALID: the on-chain record contradicts this report."
    : onChain ? "VALID: unmodified, signed by Token Scout, and recorded on-chain."
    : "VALID: unmodified and signed by Token Scout (on-chain record not found or not checked).";
  return { valid, summary, sha256: sha, checks, onChain };
}

/** Reads `get(report_hash)` from the Soroban attestation registry by simulation (no fee, no signature). */
export function registryLookup(cfg: RegistryConfig, readerKey: string) {
  const server = new rpc.Server(cfg.rpcUrl);
  return async (hash: Buffer): Promise<OnChainRecord | null> => {
    const tx = new TransactionBuilder(new Account(readerKey, "0"), { fee: "100", networkPassphrase: cfg.networkPassphrase })
      .addOperation(new Contract(cfg.contractId).call("get", nativeToScVal(hash, { type: "bytes" })))
      .setTimeout(30).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const v = sim.result?.retval ? scValToNative(sim.result.retval) : null;
    if (!v) return null;
    return {
      asset_code: String(v.asset_code), issuer: String(v.issuer), score: Number(v.score), verdict: String(v.verdict),
      attester: String(v.attester), ledger: Number(v.ledger), timestamp: Number(v.timestamp),
    };
  };
}
