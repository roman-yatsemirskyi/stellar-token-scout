/**
 * Registry of well-known Stellar assets whose issuer is verified against Horizon
 * (issuer home_domain) by test/live.test.ts. Anything that reuses one of these codes
 * with a different issuer is an impersonation.
 */
export interface KnownAsset {
  code: string;
  issuer: string;
  domain: string;
  name: string;
}

export const KNOWN_ASSETS: KnownAsset[] = [
  { code: "USDC", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", domain: "circle.com", name: "USD Coin (Circle)" },
  { code: "EURC", issuer: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2", domain: "circle.com", name: "Euro Coin (Circle)" },
  { code: "AQUA", issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA", domain: "aqua.network", name: "Aquarius" },
  { code: "yUSDC", issuer: "GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF", domain: "ultracapital.xyz", name: "Ultra Capital yUSDC" },
  { code: "yXLM", issuer: "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55", domain: "ultracapital.xyz", name: "Ultra Capital yXLM" },
];

/** Fold look-alike characters so "U5DC", "USDc", "U-S-D-C" collapse onto "USDC". */
export function normalizeCode(code: string): string {
  const map: Record<string, string> = { "0": "o", "1": "l", i: "l", "5": "s", "$": "s", "3": "e", "4": "a", "8": "b", "7": "t", "-": "", _: "", ".": "" };
  return [...code.toLowerCase()].map((c) => map[c] ?? c).join("");
}

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}
