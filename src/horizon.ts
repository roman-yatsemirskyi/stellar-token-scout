export class HorizonError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const HORIZON_URLS = {
  public: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
} as const;

/** Minimal Horizon REST client built on fetch (read-only, no keys involved). */
export class Horizon {
  constructor(
    public readonly baseUrl: string = HORIZON_URLS.public,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 15_000,
  ) {}

  async get<T = any>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new HorizonError(res.status, `Horizon ${res.status} for ${url.pathname}`);
    return (await res.json()) as T;
  }

  /** Returns null on 404 instead of throwing. */
  async getOrNull<T = any>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T | null> {
    try {
      return await this.get<T>(path, params);
    } catch (e) {
      if (e instanceof HorizonError && e.status === 404) return null;
      throw e;
    }
  }
}

/** Horizon query params for an asset in the given role (e.g. "selling", "source_asset"). */
export function assetParams(prefix: string, a: { code: string; issuer: string } | "native"): Record<string, string> {
  if (a === "native") return { [`${prefix}_asset_type`]: "native" };
  return {
    [`${prefix}_asset_type`]: a.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    [`${prefix}_asset_code`]: a.code,
    [`${prefix}_asset_issuer`]: a.issuer,
  };
}
