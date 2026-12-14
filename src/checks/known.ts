import { KNOWN_ASSETS, findBrand, hasMultipleIssuers, levenshtein, normalizeCode } from "../known.js";
import type { Context, Finding } from "../types.js";

/** Impersonation checks: exact official match, same code / other issuer, look-alike codes, vanity issuers. */
export async function checkKnownAssets({ asset }: Context): Promise<Finding[]> {
  const out: Finding[] = [];
  const official = KNOWN_ASSETS.find((k) => k.code === asset.code && k.issuer === asset.issuer);
  if (official) {
    return [{
      id: "known.official", severity: "positive", points: -30,
      title: `Matches the official ${official.name} issuer`,
      detail: `${asset.code} issued by ${asset.issuer} is the registered issuer for ${official.name} (${official.domain}).`,
      evidence: { domain: official.domain },
    }];
  }

  if (asset.code.toUpperCase() === "XLM") {
    return [{
      id: "known.fake_native", severity: "critical", points: 80,
      title: "Fake XLM: a credit asset named XLM",
      detail: "Real XLM is the native asset and has no issuer. Any token called XLM with an issuer is a counterfeit.",
    }];
  }

  const sameCode = KNOWN_ASSETS.find((k) => k.code.toLowerCase() === asset.code.toLowerCase());
  if (sameCode) {
    const exactCase = sameCode.code === asset.code;
    const shared = hasMultipleIssuers(asset.code);
    const others = KNOWN_ASSETS.filter((k) => k.code.toLowerCase() === asset.code.toLowerCase());
    out.push({
      id: "known.impersonation", severity: shared ? "high" : "critical", points: shared ? 60 : 80,
      title: `Impersonates ${sameCode.name}`,
      detail: `The code ${exactCase ? asset.code : `${asset.code} (case-folded ${sameCode.code})`} belongs to the real asset issued by ${sameCode.issuer} (${sameCode.domain}), but this asset has a different issuer. Anyone can issue a token with any code on Stellar.`,
      evidence: { officialIssuer: sameCode.issuer, officialDomain: sameCode.domain, ...(shared ? { registeredIssuers: others.map((o) => o.issuer) } : {}) },
    });
  } else if (findBrand(asset.code)) {
    const b = findBrand(asset.code)!;
    out.push({
      id: "known.brand_impersonation", severity: b.severity, points: b.severity === "critical" ? 80 : 75,
      title: `Uses the name of ${b.brand}, a famous brand with no registered Stellar issuer`,
      detail: `The code "${asset.code}" is the name of a well-known company or token (${b.brand}). It is not in the registry of verified Stellar issuers, and anyone can mint a token with any code, so this is treated as an impersonation attempt rather than a legitimate asset.`,
      evidence: { brand: b.brand },
    });
  } else {
    const norm = normalizeCode(asset.code);
    // One-character substitutions only count for long codes: with many 4-letter USD* tickers registered, USDT vs USDC would be noise.
    for (const k of KNOWN_ASSETS) {
      const kn = normalizeCode(k.code);
      const dist = levenshtein(norm, kn);
      if (norm === kn || (dist <= 1 && (norm.length !== kn.length ? kn.length >= 4 : kn.length >= 6))) {
        out.push({
          id: "known.lookalike", severity: "high", points: 45,
          title: `Look-alike of ${k.code}`,
          detail: `The code "${asset.code}" is visually confusable with ${k.code} (${k.name}) but is not issued by ${k.issuer}.`,
          evidence: { resembles: k.code, officialIssuer: k.issuer },
        });
        break;
      }
    }
  }

  // Vanity issuer address ending with / containing the code (e.g. G...USDC) is a common trick.
  const upperIssuer = asset.issuer.toUpperCase();
  const vanity = asset.code.length >= 3 && (upperIssuer.endsWith(asset.code.toUpperCase()));
  if (vanity) {
    out.push({
      id: "issuer.vanity", severity: "low", points: 5,
      title: "Issuer address is a vanity address spelling the asset code",
      detail: "The issuer's public key ends with the asset code. Scammers grind such addresses so the asset looks authentic in wallets; legitimate issuers occasionally do it too, so this is a weak signal.",
    });
  }
  return out;
}
