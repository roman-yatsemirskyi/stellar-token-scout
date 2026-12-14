import { Address, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, xdr, Networks } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import type { Report } from "./types.js";

/**
 * Optional on-chain attestation: after a paid report is issued, its SHA-256 is recorded in the
 * Soroban attestation-registry contract (contracts/attestation-registry). Enabled only when
 * REGISTRY_CONTRACT_ID is set; otherwise the server behaves exactly as before.
 */
export interface RegistryConfig {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
}

export const TESTNET_RPC = "https://soroban-testnet.stellar.org";

export function registryConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RegistryConfig | null {
  if (!env.REGISTRY_CONTRACT_ID) return null;
  return { contractId: env.REGISTRY_CONTRACT_ID, rpcUrl: env.SOROBAN_RPC || TESTNET_RPC, networkPassphrase: env.SOROBAN_NETWORK_PASSPHRASE || Networks.TESTNET };
}

/** Soroban Symbols only allow [A-Za-z0-9_]; verdicts like "likely-legit" become "likely_legit". */
export const toSymbol = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 32);

export const reportHash = (report: Report): Buffer => createHash("sha256").update(JSON.stringify(report)).digest();

/** The exact arguments of `record(report_hash, asset_code, issuer, score, verdict, attester)`. */
export function buildRecordArgs(report: Report, attester: string): xdr.ScVal[] {
  return [
    nativeToScVal(reportHash(report), { type: "bytes" }),
    nativeToScVal(toSymbol(report.asset.code), { type: "symbol" }),
    nativeToScVal(report.asset.issuer, { type: "string" }),
    nativeToScVal(report.score, { type: "u32" }),
    nativeToScVal(toSymbol(report.verdict), { type: "symbol" }),
    new Address(attester).toScVal(),
  ];
}

/** Submits the record transaction and returns its hash once it is confirmed. */
export async function recordOnChain(cfg: RegistryConfig, signer: Keypair, report: Report): Promise<string> {
  const server = new rpc.Server(cfg.rpcUrl);
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: cfg.networkPassphrase })
    .addOperation(new Contract(cfg.contractId).call("record", ...buildRecordArgs(report, signer.publicKey())))
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error("registry submit failed");
  const done = await server.pollTransaction(sent.hash, { attempts: 20 });
  if (done.status !== "SUCCESS") throw new Error(`registry tx ${sent.hash} ended with ${done.status}`);
  return sent.hash;
}
