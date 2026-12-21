import { HORIZON_URLS, Horizon } from "./horizon.js";
import { KNOWN_ASSETS, hasMultipleIssuers } from "./known.js";
import { fetchDirectory, isFlagged, type DirectoryEntry } from "./checks/directory.js";

/**
 * Live counterfeit feed: for every registered brand code with a single official issuer (USDC, AQUA, yXLM, ...)
 * list every OTHER issuer of the same code on mainnet, ranked by how many accounts it reaches (trustlines plus
 * pending claimable balances, the usual "airdrop" bait). Rebuilt from Horizon at most every TTL; nothing is
 * stored except which issuers were already seen, so newly appeared look-alikes are marked.
 */
export interface Impostor {
  code: string; issuer: string; holders: number; claimableBalances: number; liquidityPools: number;
  reach: number; clawback: boolean; firstSeenAt: string | null;
  /** Stellar Expert directory status (looked up for the top entries of each brand only). */
  directory?: { status: "flagged" | "identified" | "unlisted" | "unknown"; name?: string; tags?: string[] };
}
export interface BrandFeed { code: string; official: { issuer: string; name: string; domain: string }; impostors: number; accountsReached: number; pendingClaimableBalances: number; top: Impostor[] }
export interface Feed {
  generatedAt: string; network: "public"; brands: BrandFeed[];
  totals: { impostorIssuers: number; accountsReached: number; pendingClaimableBalances: number; newSinceStart: number };
  trackingSince: string; note: string; errors: string[];
}

const MAX_PAGES = 5;
const TOP = 10;

/**
 * Codes where a second issuer is normal, so "same code" says nothing: XRP is wrapped by many unrelated anchors
 * (StellarPort, Firefly, ...). They stay in the per-asset impersonation check, softened by the directory.
 */
const NOT_A_BRAND = new Set(["XRP"]);
const DIRECTORY_TOP = 5;

export const feedCodes = () => [...new Set(KNOWN_ASSETS.map((k) => k.code))].filter((c) => !hasMultipleIssuers(c) && !NOT_A_BRAND.has(c));

async function allIssuers(h: Horizon, code: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let p = 0; p < MAX_PAGES; p++) {
    const page = await h.get("/assets", { asset_code: code, limit: 200, cursor });
    const recs = page?._embedded?.records ?? [];
    out.push(...recs.filter((r: any) => r.asset_code === code));
    if (recs.length < 200) break;
    cursor = recs[recs.length - 1].paging_token;
  }
  return out;
}

export function createFeed(opts: { horizon?: Horizon; ttlMs?: number; now?: () => Date; directory?: ((issuer: string) => Promise<DirectoryEntry | null>) | false; retryDelayMs?: number } = {}) {
  const retryDelay = opts.retryDelayMs ?? 400;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Last known directory status per issuer, reused when a later lookup fails. */
  const dirSeen = new Map<string, NonNullable<Impostor["directory"]>>();
  const dirFn = opts.directory === false ? null : opts.directory ?? ((i: string) => fetchDirectory(i));
  const h = opts.horizon ?? new Horizon(HORIZON_URLS.public, { retries: 2 });
  const ttl = opts.ttlMs ?? 30 * 60_000;
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const seen = new Map<string, string | null>(); // issuer key -> first seen (null = present in the first snapshot)
  let first = true;
  let cache: { at: number; feed: Feed } | null = null;
  let building: Promise<Feed> | null = null;

  async function build(): Promise<Feed> {
    const at = now().toISOString();
    const errors: string[] = [];
    const brands: BrandFeed[] = [];
    for (const code of feedCodes()) {
      const official = KNOWN_ASSETS.find((k) => k.code === code)!;
      let recs: any[];
      try { recs = await allIssuers(h, code); } catch (e) { errors.push(`${code}: ${e instanceof Error ? e.message : String(e)}`); continue; }
      const fakes: Impostor[] = recs.filter((r) => r.asset_issuer !== official.issuer).map((r) => {
        const key = `${code}:${r.asset_issuer}`;
        if (!seen.has(key)) seen.set(key, first ? null : at);
        const holders = Number(r.accounts?.authorized ?? 0) + Number(r.accounts?.authorized_to_maintain_liabilities ?? 0);
        const claimableBalances = Number(r.num_claimable_balances ?? 0);
        return { code, issuer: r.asset_issuer, holders, claimableBalances, liquidityPools: Number(r.num_liquidity_pools ?? 0), reach: holders + claimableBalances, clawback: !!r.flags?.auth_clawback_enabled, firstSeenAt: seen.get(key) ?? null };
      });
      fakes.sort((a, b) => b.reach - a.reach);
      brands.push({ code, official: { issuer: official.issuer, name: official.name, domain: official.domain }, impostors: fakes.length, accountsReached: fakes.reduce((t, f) => t + f.holders, 0), pendingClaimableBalances: fakes.reduce((t, f) => t + f.claimableBalances, 0), top: fakes.slice(0, TOP) });
    }
    first = false;
    if (dirFn) {
      const look = brands.flatMap((b) => b.top.slice(0, DIRECTORY_TOP));
      const lookup = async (f: Impostor) => {
        try {
          const e = await dirFn(f.issuer);
          f.directory = !e ? { status: "unlisted" } : isFlagged(e) ? { status: "flagged", name: e.name, tags: e.tags } : e.name ? { status: "identified", name: e.name, tags: e.tags } : { status: "unlisted" };
          dirSeen.set(f.issuer, f.directory);
        } catch { f.directory = dirSeen.get(f.issuer) ?? { status: "unknown" }; }
      };
      for (let k = 0; k < look.length; k += 5) await Promise.all(look.slice(k, k + 5).map(lookup));
      // The directory rate-limits bursts: retry the misses one at a time, slower, before publishing the snapshot.
      for (const f of look.filter((x) => x.directory?.status === "unknown")) { await sleep(retryDelay); await lookup(f); }
    }
    brands.sort((a, b) => b.accountsReached - a.accountsReached);
    return {
      generatedAt: at, network: "public", brands, trackingSince: startedAt, errors,
      totals: {
        impostorIssuers: brands.reduce((t, b) => t + b.impostors, 0),
        accountsReached: brands.reduce((t, b) => t + b.accountsReached, 0),
        pendingClaimableBalances: brands.reduce((t, b) => t + b.pendingClaimableBalances, 0),
        newSinceStart: [...seen.values()].filter((v) => v !== null).length,
      },
      note: "Same code as a registered asset, different issuer. Most are counterfeits; a few can be unrelated legitimate issuers (for example XRP by Firefly), so open the full report before acting. Counts come from Horizon /assets at generation time; pages beyond 1,000 issuers per code are not read.",
    };
  }

  return {
    async get(): Promise<Feed> {
      if (cache && now().getTime() - cache.at < ttl) return cache.feed;
      if (!building) building = build().then((f) => { cache = { at: now().getTime(), feed: f }; return f; }).finally(() => { building = null; });
      // Serve the previous snapshot while a refresh runs, so a slow Horizon never blocks the page.
      if (cache) { building?.catch(() => undefined); return cache.feed; }
      return building!;
    },
  };
}
