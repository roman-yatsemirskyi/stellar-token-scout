import { Address, Keypair, scValToNative } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildRecordArgs, registryConfigFromEnv, reportHash, toSymbol } from "../src/registry.js";
import { attest } from "../src/x402.js";
import type { Report } from "../src/types.js";

const kp = Keypair.random();
const report: Report = {
  asset: { code: "USDC", issuer: Keypair.random().publicKey() }, network: "public", checkedAt: "2026-12-15T00:00:00Z",
  score: 42, grade: "D", verdict: "high-risk", summary: "s", findings: [], unverified: [],
};

describe("on-chain registry record", () => {
  it("builds the six contract arguments from a report", () => {
    const a = buildRecordArgs(report, kp.publicKey()).map((v) => scValToNative(v));
    expect(Buffer.from(a[0]).toString("hex")).toBe(attest(report, kp).sha256);
    expect(a[1]).toBe("USDC");
    expect(a[2]).toBe(report.asset.issuer);
    expect(a[3]).toBe(42);
    expect(a[4]).toBe("high_risk");
    expect(Address.fromScVal(buildRecordArgs(report, kp.publicKey())[5]).toString()).toBe(kp.publicKey());
    expect(a).toHaveLength(6);
  });
  it("makes verdicts valid Soroban symbols", () => {
    expect(toSymbol("likely-legit")).toBe("likely_legit");
    expect(reportHash(report)).toHaveLength(32);
  });
  it("is disabled unless REGISTRY_CONTRACT_ID is set", () => {
    expect(registryConfigFromEnv({})).toBeNull();
    expect(registryConfigFromEnv({ REGISTRY_CONTRACT_ID: "CABC" })?.contractId).toBe("CABC");
  });
});
