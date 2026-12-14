export class HorizonError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const HORIZON_URLS = {
  public: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
} as const;

export interface HorizonOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Retries on HTTP 429/5xx and network errors (so up to retries+1 attempts). */
  retries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = (status: number) => status === 429 || status >= 500;

/** Minimal Horizon REST client built on fetch (read-only, no keys involved). Retries transient failures with backoff. */
export class Horizon {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(public readonly baseUrl: string = HORIZON_URLS.public, opts: HorizonOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.retries = opts.retries ?? 3;
    this.baseDelayMs = opts.baseDelayMs ?? 400;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async get<T = any>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      let retryAfterMs = 0;
      try {
        const res = await this.fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(this.timeoutMs) });
        if (res.ok) return (await res.json()) as T;
        lastErr = new HorizonError(res.status, `Horizon ${res.status} for ${url.pathname}`);
        if (!RETRYABLE(res.status)) throw lastErr;
        const ra = Number(res.headers.get("retry-after"));
        if (Number.isFinite(ra) && ra > 0) retryAfterMs = Math.min(ra * 1000, 5_000);
      } catch (e) {
        if (e instanceof HorizonError && !RETRYABLE(e.status)) throw e;
        lastErr = e; // network error, timeout, or retryable HTTP status
      }
      if (attempt < this.retries) await this.sleep(Math.max(retryAfterMs, this.baseDelayMs * 2 ** attempt * (0.75 + Math.random() * 0.5)));
    }
    throw lastErr;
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
