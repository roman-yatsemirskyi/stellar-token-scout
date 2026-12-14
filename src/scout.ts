import { StrKey } from "@stellar/stellar-sdk";
import { Horizon, HORIZON_URLS } from "./horizon.js";
import { fetchToml } from "./toml.js";
import { checkKnownAssets } from "./checks/known.js";
import { checkIssuer } from "./checks/issuer.js";
import { checkToml } from "./checks/toml.js";
import { checkMarket } from "./checks/market.js";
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
}

/** Runs every check; a check that throws is recorded as unverified instead of silently passing. */
export async function scout(asset: AssetRef, opts: ScoutOptions = {}): Promise<Report> {
  const network = opts.network ?? "public";
  const ctx: Context = {
    asset,
    horizon: opts.horizon ?? new Horizon(HORIZON_URLS[network]),
    fetchToml: opts.fetchToml ?? ((d) => fetchToml(d)),
    now: opts.now ?? (() => new Date()),
  };
  const findings: Finding[] = [];
  const unverified: string[] = [];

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
  ]);

  findings.sort((a, b) => b.points - a.points);
  const score = computeScore(findings);
  const verdict = verdictFor(score, findings);
  return {
    asset, network, checkedAt: ctx.now().toISOString(), score, grade: gradeFor(score), verdict,
    summary: summarize(verdict, findings), findings, unverified,
  };
}
