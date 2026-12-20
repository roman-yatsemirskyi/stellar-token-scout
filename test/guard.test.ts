import { describe, expect, it } from "vitest";
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { guardTransaction } from "../src/guard.js";
import type { AssetRef, Report, Verdict } from "../src/types.js";

const user = Keypair.random().publicKey();
const attacker = Keypair.random().publicKey();
const FAKE = Keypair.random().publicKey();
const REAL = Keypair.random().publicKey();

const build = (...ops: any[]) => {
  let b = new TransactionBuilder(new Account(user, "1"), { fee: "100", networkPassphrase: Networks.PUBLIC }).setTimeout(60);
  for (const op of ops) b = b.addOperation(op);
  return b.build().toXDR();
};
const report = (a: AssetRef, verdict: Verdict, score: number): Report => ({
  asset: a, network: "public", checkedAt: "", score, grade: "F", verdict, summary: "",
  findings: [{ id: "x", severity: "critical", points: 80, title: `${a.code} impersonates a registered asset`, detail: "" }], unverified: [],
});
const scout = async (a: AssetRef) => (a.issuer === FAKE ? report(a, "likely-scam", 0) : report(a, "likely-legit", 100));

describe("pre-sign guard", () => {
  it("blocks a trustline to a counterfeit asset and names it", async () => {
    const r = await guardTransaction(build(Operation.changeTrust({ asset: new Asset("USDC", FAKE) })), { scout });
    expect(r.decision).toBe("block");
    expect(r.summary).toMatch(/Do NOT sign.*USDC.*likely-scam/);
    expect(r.assets[0]).toMatchObject({ asset: { code: "USDC", issuer: FAKE }, operations: [0] });
  });

  it("allows a payment in a legitimate asset", async () => {
    const r = await guardTransaction(build(Operation.payment({ destination: attacker, asset: new Asset("USDC", REAL), amount: "5" })), { scout });
    expect(r.decision).toBe("allow");
  });

  it("collects every asset of a path payment once (send, path, destination)", async () => {
    const r = await guardTransaction(build(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: "10", destination: user, destAsset: new Asset("USDC", REAL), destMin: "1", path: [new Asset("AQUA", REAL), new Asset("USDC", REAL)] })), { scout });
    expect(r.assets.map((a) => a.asset.code).sort()).toEqual(["AQUA", "USDC"]);
  });

  it("blocks account takeover: a new signer, or the master key set to 0", async () => {
    const add = await guardTransaction(build(Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 1 } })), { scout });
    expect(add.decision).toBe("block");
    expect(add.summary).toContain(attacker);
    const kill = await guardTransaction(build(Operation.setOptions({ masterWeight: 0 })), { scout });
    expect(kill.decision).toBe("block");
  });

  it("blocks an account merge to someone else", async () => {
    const r = await guardTransaction(build(Operation.accountMerge({ destination: attacker })), { scout });
    expect(r.decision).toBe("block");
    expect(r.issues[0].type).toBe("accountMerge");
  });

  it("an asset that cannot be checked is 'review', never 'allow'", async () => {
    const r = await guardTransaction(build(Operation.changeTrust({ asset: new Asset("FOO", REAL) })), { scout: async () => { throw new Error("Horizon down"); } });
    expect(r.decision).toBe("review");
    expect(r.summary).toMatch(/could not be checked/);
  });

  it("rejects input that is not a transaction", async () => {
    await expect(guardTransaction("hello", { scout })).rejects.toThrow(/Not a valid Stellar transaction/);
  });
});
