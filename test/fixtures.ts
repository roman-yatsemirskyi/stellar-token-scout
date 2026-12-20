import type { Horizon } from "../src/horizon.js";
import type { TomlResult } from "../src/types.js";

export const ISSUER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
export const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

export interface Fake {
  account?: any | null;
  firstOpAt?: string;
  asset?: any | null;
  holders?: any[];
  path?: number | null;
  /** strict-receive probe (10 XLM) finds a path: a cheap but liquid token. */
  receive?: boolean;
  /** Make the exit-simulation request fail (network error / 429). */
  pathError?: Error;
  trades?: any[];
}

/** In-memory Horizon double keyed by path. */
export function fakeHorizon(f: Fake): Horizon {
  const get = async (path: string, _p: any = {}) => {
    if (/\/operations$/.test(path)) return { _embedded: { records: f.firstOpAt ? [{ created_at: f.firstOpAt }] : [] } };
    if (path.startsWith("/accounts/")) { if (!f.account) throw Object.assign(new Error("nf"), { status: 404 }); return f.account; }
    if (path === "/assets") return { _embedded: { records: f.asset ? [f.asset] : [] } };
    if (path === "/accounts") return { _embedded: { records: f.holders ?? [] } };
    if (path === "/order_book") return { asks: [], bids: [] };
    if (path === "/paths/strict-send") { if (f.pathError) throw f.pathError; return { _embedded: { records: f.path ? [{ destination_amount: String(f.path) }] : [] } }; }
    if (path === "/paths/strict-receive") return { _embedded: { records: f.receive ? [{ source_amount: "5000" }] : [] } };
    if (path === "/trades") return { _embedded: { records: f.trades ?? [] } };
    throw new Error("unexpected " + path);
  };
  return {
    baseUrl: "fake",
    get,
    getOrNull: async (p: string, q?: any) => { try { return await get(p, q); } catch (e: any) { if (e.status === 404) return null; throw e; } },
  } as unknown as Horizon;
}

export const account = (over: any = {}) => ({
  home_domain: "example.org",
  flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
  thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  signers: [{ weight: 1, key: ISSUER, type: "ed25519_public_key" }],
  ...over,
});

export const tomlOk = (data: Record<string, unknown>) => async (): Promise<TomlResult> => ({ ok: true, url: "https://example.org/.well-known/stellar.toml", data });
export const tomlFail = (reason = "HTTP 404") => async (): Promise<TomlResult> => ({ ok: false, url: "https://example.org/.well-known/stellar.toml", reason });
