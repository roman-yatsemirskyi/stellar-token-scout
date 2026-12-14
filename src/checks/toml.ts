import type { Context, Finding } from "../types.js";
import { KNOWN_ASSETS } from "../known.js";

/** SEP-1 verification: home_domain on the issuer + stellar.toml agreeing with the on-chain asset. */
export async function checkToml({ asset, horizon, fetchToml }: Context): Promise<{ findings: Finding[]; unverified?: string }> {
  const acct = await horizon.getOrNull(`/accounts/${asset.issuer}`);
  if (!acct) return { findings: [] };
  const domain: string | undefined = acct.home_domain;
  if (!domain) {
    return { findings: [{
      id: "toml.no_domain", severity: "medium", points: 15,
      title: "Issuer has no home_domain",
      detail: "The issuer declares no website, so nobody can be held accountable for the asset and no stellar.toml can confirm it.",
    }] };
  }
  const res = await fetchToml(domain);
  if (!res.ok) {
    const known = KNOWN_ASSETS.some((k) => k.issuer === asset.issuer && k.domain === domain);
    if (known) return { findings: [], unverified: `stellar.toml for ${domain} unreachable from this network (${res.reason}); issuer is on the official registry` };
    return {
      findings: [{
        id: "toml.unreachable", severity: "medium", points: 12,
        title: `stellar.toml at ${domain} could not be fetched`,
        detail: `${res.url}: ${res.reason}. The declared domain does not confirm the asset.`,
        evidence: { domain, reason: res.reason },
      }],
    };
  }
  const out: Finding[] = [];
  const currencies = (res.data.CURRENCIES as Array<Record<string, unknown>> | undefined) ?? [];
  const accounts = (res.data.ACCOUNTS as string[] | undefined) ?? [];
  const listed = currencies.find((c) => c.code === asset.code && c.issuer === asset.issuer);
  const sameCodeOther = currencies.find((c) => c.code === asset.code && c.issuer && c.issuer !== asset.issuer);
  const issuerListed = accounts.includes(asset.issuer);

  if (listed) {
    out.push({
      id: "toml.listed", severity: "positive", points: -12,
      title: `${domain} lists this asset in its stellar.toml`,
      detail: "The domain owner confirms this exact code + issuer pair (two-way link with the issuer's home_domain). This proves control of the domain, not that the project is honest.",
      evidence: { url: res.url, name: listed.name, desc: listed.desc, anchored: listed.is_asset_anchored },
    });
    if (listed.is_unlimited === true) {
      out.push({ id: "toml.unlimited", severity: "low", points: 3, title: "Supply declared unlimited", detail: "stellar.toml says the issuer may mint without a cap." });
    }
  } else if (sameCodeOther) {
    out.push({
      id: "toml.issuer_mismatch", severity: "high", points: 35,
      title: "Domain declares a different issuer for this code",
      detail: `${domain} publishes ${asset.code} issued by ${String(sameCodeOther.issuer)}, not by ${asset.issuer}. This issuer points its home_domain at a site that disowns it.`,
      evidence: { declaredIssuer: sameCodeOther.issuer },
    });
  } else if (issuerListed) {
    out.push({ id: "toml.account_only", severity: "info", points: -3, title: "Domain lists the issuer account", detail: "The issuer is listed under ACCOUNTS but this asset has no CURRENCIES entry." });
  } else {
    out.push({
      id: "toml.not_listed", severity: "medium", points: 15,
      title: `${domain} does not mention this asset or issuer`,
      detail: "The stellar.toml loads, but it neither lists this asset nor this issuer account. A domain that does not claim the asset is no evidence for it.",
      evidence: { url: res.url },
    });
  }
  return { findings: out };
}
