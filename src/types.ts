export type Severity = "critical" | "high" | "medium" | "low" | "info" | "positive";

export interface Finding {
  /** Stable machine-readable identifier, e.g. "issuer.clawback". */
  id: string;
  severity: Severity;
  /** Points deducted from the 100-point score (negative = bonus). */
  points: number;
  title: string;
  detail: string;
  evidence?: Record<string, unknown>;
}

export interface AssetRef {
  code: string;
  issuer: string;
}

export type Verdict = "likely-legit" | "caution" | "high-risk" | "likely-scam";

export interface Report {
  asset: AssetRef;
  network: "public" | "testnet";
  checkedAt: string;
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  verdict: Verdict;
  summary: string;
  findings: Finding[];
  /** Checks that could not complete (network error, missing data). Never counted as clean. */
  unverified: string[];
}

export interface Context {
  asset: AssetRef;
  horizon: import("./horizon.js").Horizon;
  fetchToml: (domain: string) => Promise<TomlResult>;
  now: () => Date;
  /** Stellar Expert directory lookup for the issuer (mainnet). Undefined = not consulted (e.g. testnet, offline tests). */
  directory?: (issuer: string) => Promise<import("./checks/directory.js").DirectoryEntry | null>;
}

export type TomlResult =
  | { ok: true; url: string; data: Record<string, unknown> }
  | { ok: false; url: string; reason: string };
