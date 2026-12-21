import { describe, expect, it } from "vitest";
import { Account, Asset, Keypair, LiquidityPoolAsset, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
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

  it("blocks a trustline to a liquidity pool that contains a counterfeit asset (both pool assets are scouted)", async () => {
    const pool = new LiquidityPoolAsset(Asset.native(), new Asset("USDC", FAKE), 30);
    const r = await guardTransaction(build(Operation.changeTrust({ asset: pool })), { scout });
    expect(r.decision).toBe("block");
    expect(r.assets.map((a) => a.asset.issuer)).toEqual([FAKE]);
  });

  it("removing a trustline to a counterfeit (limit 0) is allowed: dropping a bad asset is safe", async () => {
    const r = await guardTransaction(build(Operation.changeTrust({ asset: new Asset("USDC", FAKE), limit: "0" })), { scout });
    expect(r.decision).toBe("allow");
    expect(r.assets).toEqual([]);
  });

  it("allows a payment in a legitimate asset, and says recipients and amounts are not judged", async () => {
    const r = await guardTransaction(build(Operation.payment({ destination: attacker, asset: new Asset("USDC", REAL), amount: "5" })), { scout });
    expect(r.decision).toBe("allow");
    expect(r.summary).toMatch(/does not judge recipients or amounts/);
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

  it("never says 'allow' for a Soroban call; token approve/transfer is a warning naming contract and function", async () => {
    const contract = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const approve = await guardTransaction(build(Operation.invokeContractFunction({ contract, function: "approve", args: [] })), { scout });
    expect(approve.decision).toBe("warn");
    expect(approve.summary).toMatch(new RegExp(`approve\\(\\) on Soroban contract ${contract}`));
    const other = await guardTransaction(build(Operation.invokeContractFunction({ contract, function: "swap", args: [] })), { scout });
    expect(other.decision).toBe("review");
    expect(other.summary).toMatch(/does not read what the contract does/);
  });

  it("operations the guard does not analyse are 'review' (liquidity pools, trustline flags, sponsorship)", async () => {
    const pool = "a".repeat(64);
    for (const op of [
      Operation.liquidityPoolWithdraw({ liquidityPoolId: pool, amount: "1", minAmountA: "0", minAmountB: "0" }),
      Operation.setTrustLineFlags({ trustor: attacker, asset: new Asset("USDC", REAL), flags: { authorized: false } }),
      Operation.beginSponsoringFutureReserves({ sponsoredId: attacker }),
    ]) {
      const r = await guardTransaction(build(op), { scout });
      expect(r.decision, String(op)).toBe("review");
      expect(r.summary).toMatch(/not analysed by the guard/);
    }
  });

  it("warns on threshold changes and on removing a signer", async () => {
    const th = await guardTransaction(build(Operation.setOptions({ highThreshold: 255 })), { scout });
    expect(th.decision).toBe("warn");
    expect(th.summary).toMatch(/signature thresholds/);
    const rm = await guardTransaction(build(Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 0 } })), { scout });
    expect(rm.decision).toBe("warn");
    expect(rm.summary).toMatch(/Removes a signer/);
  });

  it("a counterfeit hidden behind 20 clean assets still makes the transaction 'review' at least", async () => {
    const ops = Array.from({ length: 20 }, (_, k) => Operation.changeTrust({ asset: new Asset(`T${k}`, REAL) }));
    ops.push(Operation.changeTrust({ asset: new Asset("USDC", FAKE) }));
    const r = await guardTransaction(build(...ops), { scout });
    expect(r.assets).toHaveLength(20);
    expect(r.decision).toBe("review");
    expect(r.summary).toMatch(/first 20 of 21 assets/);
  });

  it("reads a fee-bump envelope (the inner transaction is checked)", async () => {
    const kp = Keypair.random();
    const inner = TransactionBuilder.fromXDR(build(Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 1 } })), Networks.PUBLIC) as any;
    const bump = TransactionBuilder.buildFeeBumpTransaction(kp, "200", inner, Networks.PUBLIC).toXDR();
    const r = await guardTransaction(bump, { scout });
    expect(r.decision).toBe("block");
  });

  it("rejects input that is not a transaction", async () => {
    await expect(guardTransaction("hello", { scout })).rejects.toThrow(/Not a valid Stellar transaction/);
  });
});
