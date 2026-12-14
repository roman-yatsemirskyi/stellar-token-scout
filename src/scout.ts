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

export function parseAsset(input: string): AssetRef {
  const [code, issuer, ...rest] = input.trim().split(/[:-]/); // CODE:ISSUER or CODE-ISSUER
  if (rest.length || !code || !issuer || !CODE.test(code) || !STRKEY.test(issuer)) {
    throw new Error('Asset must look like "CODE:GISSUER..." (1-12 alphanumerics, 56-char Stellar public key)');
  }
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
