import type { Context, Finding } from "../types.js";

/** An entry of the public Stellar Expert directory (https://github.com/stellar-expert/public-directory). */
export interface DirectoryEntry { address: string; name?: string; domain?: string; tags?: string[] }

/** Tags the directory uses for accounts reported as scams or unsafe to interact with. */
export const BAD_TAGS = ["malicious", "unsafe"] as const;

export const directoryUrl = (issuer: string) => `https://api.stellar.expert/explorer/directory/${issuer}`;

/** Default lookup: null when the account is not in the directory (HTTP 404); throws on network/other errors. */
export async function fetchDirectory(issuer: string, fetchImpl: typeof fetch = fetch, retries = 1): Promise<DirectoryEntry | null> {
  let res: Response;
  try {
    res = await fetchImpl(directoryUrl(issuer), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
  } catch (e) {
    if (retries > 0) return fetchDirectory(issuer, fetchImpl, retries - 1);
    throw e;
  }
  if (res.status === 404) return null;
  if (!res.ok && retries > 0 && (res.status >= 500 || res.status === 429)) return fetchDirectory(issuer, fetchImpl, retries - 1);
  if (!res.ok) throw new Error(`Stellar Expert directory HTTP ${res.status}`);
  const d = (await res.json()) as DirectoryEntry;
  return d && typeof d === "object" && d.address === issuer ? d : null;
}

export const isFlagged = (e: DirectoryEntry | null | undefined) => !!e?.tags?.some((t) => (BAD_TAGS as readonly string[]).includes(t));
export const isListedClean = (e: DirectoryEntry | null | undefined) => !!e && !isFlagged(e) && !!e.name;

/**
 * Community/curated reputation of the issuer account.
 * Flagged (malicious/unsafe) → critical. Listed with a name and no bad tag → a positive identity signal.
 * Mainnet only: the directory describes public-network accounts.
 */
export async function checkDirectory(ctx: Context): Promise<{ findings: Finding[]; entry: DirectoryEntry | null }> {
  if (!ctx.directory) return { findings: [], entry: null };
  const entry = await ctx.directory(ctx.asset.issuer);
  if (!entry) return { findings: [], entry: null };
  const label = `${entry.name ?? "unnamed"}${entry.domain ? ` (${entry.domain})` : ""}`;
  const tags = (entry.tags ?? []).join(", ") || "none";
  if (isFlagged(entry)) {
    return {
      entry,
      findings: [{
        id: "directory.flagged", severity: "critical", points: 90,
        title: `Issuer is flagged as ${entry.tags!.filter((t) => (BAD_TAGS as readonly string[]).includes(t)).join(" / ")} in the Stellar Expert directory`,
        detail: `The public Stellar Expert directory lists the issuer ${ctx.asset.issuer} as "${label}" with tags: ${tags}. Accounts get these tags after scam reports.`,
        evidence: { source: directoryUrl(ctx.asset.issuer), name: entry.name, domain: entry.domain, tags: entry.tags },
      }],
    };
  }
  if (isListedClean(entry)) {
    return {
      entry,
      findings: [{
        id: "directory.listed", severity: "positive", points: -15,
        title: `Issuer is identified in the Stellar Expert directory as ${label}`,
        detail: `The public Stellar Expert directory names this issuer "${label}" (tags: ${tags}) and has no scam tag on it.`,
        evidence: { source: directoryUrl(ctx.asset.issuer), name: entry.name, domain: entry.domain, tags: entry.tags },
      }],
    };
  }
  return { findings: [], entry };
}
