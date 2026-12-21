import { Address, Asset, FeeBumpTransaction, LiquidityPoolAsset, Networks, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";

type Operation = Transaction["operations"][number];
import type { AssetRef, Report, Verdict } from "./types.js";

/**
 * Pre-sign guard: read a transaction (XDR) BEFORE it is signed and say whether to sign it.
 * It finds every non-native asset the transaction touches and scouts each one, and it flags operations that
 * hand over the account itself (new signers, master key removed, account merge), which is how Stellar
 * "drainer" phishing works.
 */
export type Decision = "allow" | "review" | "warn" | "block";

export interface GuardIssue { severity: "critical" | "high" | "medium"; operation: number; type: string; message: string }
export interface GuardResult {
  decision: Decision;
  summary: string;
  source: string;
  operations: number;
  assets: Array<{ asset: AssetRef; operations: number[]; score: number | null; verdict: Verdict | null; reasons: string[]; error?: string }>;
  issues: GuardIssue[];
}

const MAX_ASSETS = 20;
const CONCURRENCY = 5;
const RANK: Record<Decision, number> = { allow: 0, review: 1, warn: 2, block: 3 };
const fromVerdict = (v: Verdict): Decision => (v === "likely-scam" ? "block" : v === "high-risk" ? "warn" : v === "caution" ? "review" : "allow");

export function parseTransaction(xdr: string, network: "public" | "testnet"): Transaction {
  const pass = network === "public" ? Networks.PUBLIC : Networks.TESTNET;
  let tx: Transaction | FeeBumpTransaction;
  try { tx = TransactionBuilder.fromXDR(xdr.trim(), pass); } catch { throw new Error("Not a valid Stellar transaction envelope (base64 XDR expected)"); }
  return tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
}

function assetsOf(op: Operation): Asset[] {
  const o = op as unknown as Record<string, unknown>;
  const out: unknown[] = [];
  switch (op.type) {
    case "payment": case "createClaimableBalance": case "clawback": out.push(o.asset); break;
    case "pathPaymentStrictSend": case "pathPaymentStrictReceive": out.push(o.sendAsset, o.destAsset, ...((o.path as unknown[]) ?? [])); break;
    case "manageSellOffer": case "manageBuyOffer": case "createPassiveSellOffer": out.push(o.selling, o.buying); break;
    case "changeTrust": {
      // A trustline to a liquidity pool share holds BOTH pool assets, so scout both of them.
      const line = o.line;
      // limit 0 REMOVES the trustline: getting rid of a bad asset is safe, so it is not scouted.
      if (Number(o.limit) === 0) break;
      if (line instanceof LiquidityPoolAsset) out.push(line.assetA, line.assetB); else out.push(line);
      break;
    }
    case "allowTrust": break;
    default: break;
  }
  return out.filter((a): a is Asset => a instanceof Asset && !a.isNative());
}

/**
 * Operations whose effect the guard fully understands: their only risk is the assets they touch, which are
 * scouted. Every other operation type is reported, so "allow" is never given for something we did not read.
 */
const UNDERSTOOD = new Set([
  "payment", "pathPaymentStrictSend", "pathPaymentStrictReceive", "manageSellOffer", "manageBuyOffer",
  "createPassiveSellOffer", "changeTrust", "createAccount", "createClaimableBalance", "claimClaimableBalance",
  "bumpSequence", "manageData", "setOptions", "accountMerge",
]);

/** Soroban functions that hand value or spending rights to someone else (SEP-41 token interface). */
const VALUE_FNS = new Set(["approve", "transfer", "transfer_from", "burn", "burn_from"]);

function contractCall(o: Record<string, any>): { contract?: string; fn?: string } {
  try {
    const hf = o.func;
    if (!hf) return {};
    // Newer SDKs expose plain objects ({ type, invokeContract: { contractAddress, functionName } }),
    // older ones XDR unions with accessor methods; accept both.
    const kind = typeof hf.switch === "function" ? hf.switch().name : hf.type;
    if (kind !== "hostFunctionTypeInvokeContract") return {};
    const args = typeof hf.invokeContract === "function" ? hf.invokeContract() : hf.invokeContract;
    const val = (x: unknown) => (typeof x === "function" ? (x as () => unknown).call(args) : x);
    const addr = val(args.contractAddress);
    let contract: string;
    if (typeof addr === "string") contract = addr;
    else { try { contract = Address.fromScAddress(addr as any).toString(); } catch { contract = "an unknown contract"; } }
    return { contract, fn: String(val(args.functionName)) };
  } catch { return {}; }
}

/** Operation-level red flags that do not depend on any asset. */
function opIssues(op: Operation, i: number, txSource: string): GuardIssue[] {
  const o = op as unknown as Record<string, any>;
  const who = o.source ?? txSource;
  const out: GuardIssue[] = [];
  const add = (severity: GuardIssue["severity"], message: string) => out.push({ severity, operation: i, type: op.type, message });
  if (op.type === "setOptions") {
    if (o.signer && Number(o.signer.weight) > 0) {
      const key = o.signer.ed25519PublicKey ?? o.signer.sha256Hash ?? o.signer.preAuthTx ?? o.signer.ed25519SignedPayload ?? "a new key";
      add("critical", `Adds ${typeof key === "string" ? key : "a new key"} as a signer of ${who}. Whoever holds that key can move everything in the account. This is how Stellar drainer scams take over wallets.`);
    } else if (o.signer && Number(o.signer.weight) === 0) {
      add("high", `Removes a signer from ${who}. If that signer was a co-signer or a recovery key, the account's protection changes.`);
    }
    if (o.masterWeight !== undefined && Number(o.masterWeight) === 0) {
      add("critical", `Sets the master key weight of ${who} to 0: you would lose control of your own account.`);
    }
    if (o.lowThreshold !== undefined || o.medThreshold !== undefined || o.highThreshold !== undefined) {
      add("high", `Changes the signature thresholds of ${who}. Raised thresholds can lock you out; lowered ones let fewer keys move funds.`);
    }
    if (o.homeDomain !== undefined || o.setFlags !== undefined || o.clearFlags !== undefined) {
      add("medium", "Changes account settings (home domain or flags). Make sure you intended this.");
    }
  } else if (op.type === "accountMerge") {
    add("critical", `Merges ${who} into ${o.destination}: the whole XLM balance is sent there and the account is deleted.`);
  } else if (op.type === "invokeHostFunction") {
    const { contract, fn } = contractCall(o);
    const auth = Array.isArray(o.auth) ? o.auth.length : 0;
    if (fn && VALUE_FNS.has(fn)) {
      add("high", `Calls ${fn}() on Soroban contract ${contract}${auth ? ` with ${auth} authorization entr${auth === 1 ? "y" : "ies"}` : ""}: this can move your tokens or let someone else spend them. Check the contract, the recipient and the amount.`);
    } else {
      add("medium", `Calls a Soroban smart contract${contract ? ` (${contract}${fn ? `, function ${fn}` : ""})` : ""}. The guard does not read what the contract does; review it before signing.`);
    }
  } else if (!UNDERSTOOD.has(op.type)) {
    add("medium", `Operation "${op.type}" is not analysed by the guard (liquidity pools, sponsorship, trustline flags and similar). Review it before signing.`);
  }
  return out;
}

export async function guardTransaction(xdr: string, opts: { network?: "public" | "testnet"; scout: (a: AssetRef) => Promise<Report> }): Promise<GuardResult> {
  const network = opts.network ?? "public";
  const tx = parseTransaction(xdr, network);
  const issues: GuardIssue[] = [];
  const seen = new Map<string, { asset: AssetRef; operations: number[] }>();
  tx.operations.forEach((op, i) => {
    issues.push(...opIssues(op, i, tx.source));
    for (const a of assetsOf(op)) {
      const key = `${a.getCode()}:${a.getIssuer()}`;
      const e = seen.get(key) ?? { asset: { code: a.getCode(), issuer: a.getIssuer() as string }, operations: [] as number[] };
      if (!e.operations.includes(i)) e.operations.push(i);
      seen.set(key, e);
    }
  });
  const list = [...seen.values()].slice(0, MAX_ASSETS);
  const scan = async (e: { asset: AssetRef; operations: number[] }) => {
    try {
      const r = await opts.scout(e.asset);
      const reasons = r.findings.filter((f) => f.points > 0).slice(0, 3).map((f) => f.title);
      return { ...e, score: r.score, verdict: r.verdict, reasons };
    } catch (err) {
      return { ...e, score: null, verdict: null, reasons: [], error: err instanceof Error ? err.message : String(err) };
    }
  };
  const assets: GuardResult["assets"] = [];
  for (let k = 0; k < list.length; k += CONCURRENCY) assets.push(...(await Promise.all(list.slice(k, k + CONCURRENCY).map(scan))));

  let decision: Decision = "allow";
  const bump = (d: Decision) => { if (RANK[d] > RANK[decision]) decision = d; };
  for (const a of assets) bump(a.verdict ? fromVerdict(a.verdict) : "review");
  if (seen.size > list.length) bump("review");
  for (const x of issues) bump(x.severity === "critical" ? "block" : x.severity === "high" ? "warn" : "review");

  const bad = assets.filter((a) => a.verdict === "likely-scam" || a.verdict === "high-risk");
  const parts: string[] = [];
  for (const x of issues.filter((x) => x.severity === "critical")) parts.push(x.message);
  for (const a of bad) parts.push(`${a.asset.code} (${a.asset.issuer.slice(0, 6)}...${a.asset.issuer.slice(-4)}) is rated ${a.verdict} (${a.score}/100): ${a.reasons[0] ?? "see report"}.`);
  for (const a of assets.filter((a) => a.verdict === null)) parts.push(`${a.asset.code} could not be checked (${a.error}); treat as unverified.`);
  const head = { allow: "No risk signals found in the assets or operations. The guard does not judge recipients or amounts: check who receives what before signing.", review: "Review before signing.", warn: "Warning: high risk, do not sign unless you are sure.", block: "Do NOT sign this transaction." }[decision];
  if (seen.size > list.length) parts.push(`Only the first ${list.length} of ${seen.size} assets were checked; the rest are unverified.`);
  for (const x of issues.filter((x) => x.severity !== "critical")) parts.push(x.message);
  return { decision, summary: [head, ...parts].join(" "), source: tx.source, operations: tx.operations.length, assets, issues };
}
