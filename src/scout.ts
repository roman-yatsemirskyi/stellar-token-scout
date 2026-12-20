import { StrKey } from "@stellar/stellar-sdk";
import { Horizon, HORIZON_URLS } from "./horizon.js";
import { fetchToml } from "./toml.js";
import { checkKnownAssets } from "./checks/known.js";
import { checkIssuer } from "./checks/issuer.js";
import { checkToml } from "./checks/toml.js";
import { checkMarket } from "./checks/market.js";
import { checkDirectory, fetchDirectory, isListedClean, type DirectoryEntry } from "./checks/directory.js";
import { KNOWN_ASSETS } from "./known.js";
import { computeScore, gradeFor, summarize, verdictFor } from "./score.js";
import type { AssetRef, Context, Finding, Report } from "./types.js";

const STRKEY = /^G[A-Z2-7]{55}$/;
const CODE = /^[A-Za-z0-9]{1,12}$/;

/**
 * Parses "CODE:ISSUER", "CODE ISSUER" or "CODE-ISSUER". Throws an Error whose message says exactly what is wrong.
 */
export function parseAsset(input: string): AssetRef {
  const s = (input ?? "").trim();
  if (!s) throw new Error('No asset given. Use CODE:ISSUER, for example USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN');
  let parts: string[];
  if (s.includes(":")) parts = s.split(":");
  else if (/\s/.test(s)) parts = s.split(/\s+/);
  else if (s.includes("-")) parts = s.split("-");
  else if (STRKEY.test(s)) throw new Error("Only an issuer was given; add the asset code in front, like CODE:" + s);
  else if (CODE.test(s)) throw new Error(`Missing the issuer after "${s}". Write ${s}:GISSUER... (a colon) or "${s} GISSUER..." (a space)`);
  else throw new Error('Missing separator: put a colon between code and issuer (CODE:ISSUER) or separate them with a space');
  if (parts.length !== 2) throw new Error(`Expected exactly one code and one issuer but found ${parts.length} parts; use CODE:ISSUER`);
  const [code, issuer] = parts;
  if (!code) throw new Error("Asset code is empty before the separator; use CODE:ISSUER");
  if (!CODE.test(code)) throw new Error(`Invalid asset code "${code}": must be 1-12 letters or digits (no symbols or spaces)`);
  if (!issuer) throw new Error(`Issuer is empty after "${code}:"; paste the 56-character issuer address starting with G`);
  if (issuer[0] !== "G") throw new Error(`Invalid issuer: a Stellar issuer address starts with "G" (got "${issuer.slice(0, 1)}...")`);
  if (issuer.length !== 56) throw new Error(`Invalid issuer: expected 56 characters, got ${issuer.length}`);
  if (!STRKEY.test(issuer)) throw new Error("Invalid issuer: contains characters that are not valid in a Stellar address (only A-Z and 2-7)");
  if (!StrKey.isValidEd25519PublicKey(issuer)) throw new Error("Invalid issuer: checksum does not match, so the address has a typo");
  return { code, issuer };
}

export interface ScoutOptions {
  network?: "public" | "testnet";
  horizon?: Horizon;
  fetchToml?: Context["fetchToml"];
  now?: () => Date;
  /**
   * Stellar Expert directory lookup. Default: the live API on the public network when Horizon is not injected;
   * pass false to skip it (offline tests), or a function to fake it.
   */
  directory?: Context["directory"] | false;
}

/** Runs every check; a check that throws is recorded as unverified instead of silently passing. */
export async function scout(asset: AssetRef, opts: ScoutOptions = {}): Promise<Report> {
  const network = opts.network ?? "public";
  const ctx: Context = {
    asset,
    horizon: opts.horizon ?? new Horizon(HORIZON_URLS[network]),
    fetchToml: opts.fetchToml ?? ((d) => fetchToml(d)),
    now: opts.now ?? (() => new Date()),
    directory: opts.directory === false ? undefined
      : opts.directory ?? (network === "public" && !opts.horizon ? (i) => fetchDirectory(i) : undefined),
  };
  const findings: Finding[] = [];
  const unverified: string[] = [];
  let dir: DirectoryEntry | null = null;

  const run = async (name: string, fn: () => Promise<Finding[] | { findings: Finding[]; unverified?: string }>) => {
    try {
      const r = await fn();
      if (Array.isArray(r)) findings.push(...r);
      else { findings.push(...r.findings); if (r.unverified) unverified.push(`${name}: ${r.unverified}`); }
    } catch (e) {
      unverified.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  await Promise.all([
    run("known-assets", () => checkKnownAssets(ctx)),
    run("issuer", () => checkIssuer(ctx)),
    run("stellar.toml", () => checkToml(ctx)),
    run("market", () => checkMarket(ctx)),
    run("stellar-expert-directory", async () => { const r = await checkDirectory(ctx); dir = r.entry; return r.findings; }),
  ]);

  const official = KNOWN_ASSETS.some((k) => k.issuer === asset.issuer);
  if (!official && isListedClean(dir)) reweighForIdentifiedIssuer(findings, dir!);
  if (official) {
    const name = KNOWN_ASSETS.find((k) => k.issuer === asset.issuer)?.name ?? "a registered issuer";
    for (const f of findings) if (PERMISSION_FLAGS.has(f.id) && f.points > 0) {
      f.severity = "info"; f.points = 0;
      f.detail += ` Shown for information: this is the registered issuer (${name}), which uses this control for regulatory compliance.`;
    }
  }
  capThinMarket(findings, official);
  capIncomplete(findings, unverified, official);

  findings.sort((a, b) => b.points - a.points);
  const score = computeScore(findings);
  const verdict = verdictFor(score, findings);
  return {
    asset, network, checkedAt: ctx.now().toISOString(), score, grade: gradeFor(score), verdict,
    summary: summarize(verdict, findings), findings, unverified,
  };
}

const PERMISSION_FLAGS = new Set(["issuer.clawback", "issuer.revocable", "issuer.auth_required"]);

/**
 * The issuer is publicly identified (Stellar Expert directory, no scam tag) but is not in our registry.
 * Reusing a famous code is then most likely a second legitimate issuer (e.g. XRP by Firefly), not a counterfeit,
 * and compliance flags (clawback/freeze/approval) are what regulated issuers such as MoneyGram use.
 * The signals stay visible; only their weight changes, and the reason is written into each finding.
 */
export function reweighForIdentifiedIssuer(findings: Finding[], dir: DirectoryEntry): void {
  const who = `${dir.name}${dir.domain ? ` (${dir.domain})` : ""}`;
  const permissioned = findings.some((f) => f.id === "issuer.auth_required");
  for (const f of findings) {
    if (f.id === "known.impersonation" || f.id === "known.brand_impersonation" || f.id === "known.lookalike") {
      f.severity = "medium"; f.points = 15;
      f.detail += ` However, the Stellar Expert directory identifies this issuer as ${who}, so this is likely another issuer of the same name rather than a counterfeit. Confirm the issuer is the one you intend to hold.`;
    } else if (PERMISSION_FLAGS.has(f.id)) {
      f.severity = "info"; f.points = 0;
      f.detail += ` Not penalized: the issuer is publicly identified as ${who}, and regulated issuers use this control for compliance.`;
    } else if (f.id === "market.no_exit" && permissioned) {
      f.severity = "info"; f.points = 0;
      f.title = `Permissioned asset: no open market path to XLM`;
      f.detail = `Holders need the issuer's approval (AUTH_REQUIRED), so the asset moves only between approved accounts and is redeemed through ${who}, not on the open DEX.`;
    }
  }
}

/** A tiny, concentrated market cannot earn a "likely legit" verdict on paper signals alone. */
function capThinMarket(findings: Finding[], official: boolean): void {
  if (official) return;
  const holders = Number(findings.find((f) => f.id === "market.holders")?.evidence?.holders ?? NaN);
  const top = Number(findings.find((f) => f.id === "market.concentration")?.evidence?.topShare ?? 0);
  if (!(holders < 100)) return;
  const score = computeScore(findings);
  if (score <= THIN_CAP) return;
  const raw = rawScore(findings);
  findings.push({
    id: "market.thin_cap", severity: "medium", points: raw - THIN_CAP,
    title: `Score capped at ${THIN_CAP}: only ${holders} holder(s)${top >= 0.5 ? `, top wallet ${(top * 100).toFixed(0)}%` : ""}`,
    detail: "With under 100 holders, metadata such as a stellar.toml or an old issuer account is cheap to set up, so the asset cannot be rated likely legit until real adoption exists.",
    evidence: { holders, topShare: top || undefined, cap: THIN_CAP },
  });
}
const THIN_CAP = 69;

/**
 * A check that could not run must never let an asset look clean: the missing check may be the one that
 * would have caught it (e.g. a scam tag in the Stellar Expert directory). Registry assets are exempt because
 * their identity is already proven by the pinned issuer.
 */
function capIncomplete(findings: Finding[], unverified: string[], official: boolean): void {
  if (official || unverified.length === 0) return;
  if (computeScore(findings) <= INCOMPLETE_CAP) return;
  const names = unverified.map((u) => u.split(":")[0]);
  findings.push({
    id: "verification.incomplete", severity: "medium", points: rawScore(findings) - INCOMPLETE_CAP,
    title: `Score capped at ${INCOMPLETE_CAP}: ${unverified.length} check(s) could not run (${names.join(", ")})`,
    detail: "Part of the evidence was unavailable at check time, so the asset cannot be rated likely legit. Run the check again later.",
    evidence: { unverified, cap: INCOMPLETE_CAP },
  });
}
const INCOMPLETE_CAP = 69;

/** Score before clamping to 0..100, so a cap deduction lands exactly on the cap even when bonuses exceed 100. */
const rawScore = (findings: Finding[]) => 100 - findings.reduce((t, f) => t + f.points, 0);
