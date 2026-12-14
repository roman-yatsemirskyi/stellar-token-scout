/**
 * Registry of well-known Stellar assets (selected from the Stellar Expert top-rated list on
 * 2026-12-15). Every issuer's on-chain home_domain was checked against Horizon when added and is
 * re-checked by test/live.test.ts. Generic fiat tickers (ARS, PEN, ARST, USD, USDM...) are deliberately left out: many unrelated anchors legitimately reuse them, so flagging them would be a false positive. Anything that reuses one of these codes with a different issuer is
 * an impersonation (high rather than critical where several registered issuers share a code).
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
  { code: "EURC", issuer: "GAQRF3UGHBT6JYQZ7YSUYCIYWAF4T2SAA5237Q5LIQYJOHHFAWDXZ7NM", domain: "mykobo.co", name: "EURC (Mykobo)" },
  { code: "AQUA", issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA", domain: "aqua.network", name: "Aquarius" },
  { code: "yUSDC", issuer: "GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF", domain: "ultracapital.xyz", name: "Ultra Capital yUSDC" },
  { code: "yXLM", issuer: "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55", domain: "ultracapital.xyz", name: "Ultra Capital yXLM" },
  { code: "yBTC", issuer: "GBUVRNH4RW4VLHP4C5MOF46RRIRZLAVHYGX45MVSTKA2F6TMR7E7L6NW", domain: "ultracapital.xyz", name: "Ultra Capital yBTC" },
  { code: "yETH", issuer: "GDYQNEF2UWTK4L6HITMT53MZ6F5QWO3Q4UVE6SCGC4OMEQIZQQDERQFD", domain: "ultracapital.xyz", name: "Ultra Capital yETH" },
  { code: "BTC", issuer: "GDPJALI4AZKUU2W426U5WKMAT6CN3AJRPIIRYR2YM54TL2GDWO5O2MZM", domain: "ultracapital.xyz", name: "Bitcoin (Ultra Capital)" },
  { code: "ETH", issuer: "GBFXOHVAS43OIWNIO7XLRJAHT3BICFEIKOJLZVXNT572MISM4CMGSOCC", domain: "ultracapital.xyz", name: "Ethereum (Ultra Capital)" },
  { code: "BTC", issuer: "GBVOL67TMUQBGL4TZYNMY3ZQ5WGQYFPFD5VJRWXR72VA33VFNL225PL5", domain: "stellarport.io", name: "Bitcoin (StellarPort)" },
  { code: "ETH", issuer: "GBVOL67TMUQBGL4TZYNMY3ZQ5WGQYFPFD5VJRWXR72VA33VFNL225PL5", domain: "stellarport.io", name: "Ethereum (StellarPort)" },
  { code: "XRP", issuer: "GBVOL67TMUQBGL4TZYNMY3ZQ5WGQYFPFD5VJRWXR72VA33VFNL225PL5", domain: "stellarport.io", name: "Ripple (StellarPort)" },
  { code: "SHX", issuer: "GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH", domain: "stronghold.co", name: "Stronghold SHx" },
  { code: "PYUSD", issuer: "GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5", domain: "token-metadata.paxos.com", name: "PayPal USD (Paxos)" },
  { code: "USDY", issuer: "GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6", domain: "ondo.finance", name: "Ondo US Dollar Yield" },
  { code: "CETES", issuer: "GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC", domain: "etherfuse.com", name: "Etherfuse CETES" },
  { code: "USTRY", issuer: "GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC", domain: "etherfuse.com", name: "Etherfuse USTRY" },
  { code: "EURMTL", issuer: "GACKTN5DAZGWXRWB2WLM6OPBDHAMT6SJNGLJZPQMEZBUR4JUGBX2UK7V", domain: "mtlf.me", name: "Montelibero EURMTL" },
  { code: "MTL", issuer: "GACKTN5DAZGWXRWB2WLM6OPBDHAMT6SJNGLJZPQMEZBUR4JUGBX2UK7V", domain: "mtlf.me", name: "Montelibero MTL" },
  { code: "NGNC", issuer: "GASBV6W7GGED66MXEVC7YZHTWWYMSVYEY35USF2HJZBLABLYIFQGXZY6", domain: "ngnc.online", name: "NGN Coin (LINK)" },
  { code: "CLPX", issuer: "GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G", domain: "clpx.finance", name: "Chilean Peso (CLPX)" },
  { code: "ZARZ", issuer: "GAROH4EV3WVVTRQKEY43GZK3XSRBEYETRVZ7SVG5LHWOAANSMCTJBB3U", domain: "zeam.money", name: "Zeam ZAR" },
  { code: "USDZ", issuer: "GAKTLPC4ZV37SSCITQ5IS5AQ4WPF4CF4VZJQPPAROSGXMYOATF5U6XPR", domain: "zeam.money", name: "Zeam USD" },
  { code: "XCHF", issuer: "GDPKQ2TSNJOFSEE7XSUXPWRP27H6GFGLWD7JCHNEYYWQVGFA543EVBVT", domain: "kbtrading.org", name: "Swiss Franc (KB Trading)" },
];

/** True when more than one registered issuer legitimately uses this code (EURC, BTC, ETH). */
export const hasMultipleIssuers = (code: string): boolean =>
  KNOWN_ASSETS.filter((k) => k.code.toLowerCase() === code.toLowerCase()).length > 1;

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

/**
 * Famous off-chain brands and tickers that have NO registered issuer on Stellar. A credit asset with one of these
 * codes from an unregistered issuer is a classic impersonation, so it must never score as legit.
 * "critical" = unambiguous brand / stablecoin name (counted as a scam); "high" = a common word that a legitimate
 * unrelated project could also use, so it caps the verdict at high-risk instead of scam.
 */
export const BRAND_IMPERSONATION: { code: string; brand: string; severity: "critical" | "high" }[] = [
  ...["PAYPAL", "MICROSOFT", "GOOGLE", "TETHER", "BINANCE", "MASTERCARD", "NVIDIA", "COINBASE", "OPENAI", "SAMSUNG", "WALMART", "BLACKROCK", "ALIPAY", "WECHAT", "ALIBABA", "NETFLIX", "SPOTIFY", "USDT", "BUSD", "BNB", "FACEBOOK", "TWITTER", "INSTAGRAM", "TIKTOK", "WESTERNUNION", "MONEYGRAM", "JPMORGAN", "GOLDMANSACHS", "ROBINHOOD", "KRAKEN"]
    .map((code) => ({ code, brand: code, severity: "critical" as const })),
  ...["APPLE", "AMAZON", "META", "VISA", "TESLA", "UBER", "SHELL", "NIKE", "DISNEY", "INTEL", "ORACLE", "STRIPE", "SQUARE"]
    .map((code) => ({ code, brand: code, severity: "high" as const })),
];

export function findBrand(code: string) {
  const c = code.toLowerCase();
  const n = normalizeCode(code);
  return BRAND_IMPERSONATION.find((b) => b.code.toLowerCase() === c || (b.code.length >= 6 && normalizeCode(b.code) === n));
}
