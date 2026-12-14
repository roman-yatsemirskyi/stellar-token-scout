// Live tests against Stellar mainnet Horizon (read-only). Run with: npm run test:live
import { describe, expect, it } from "vitest";
import { Horizon } from "../src/horizon.js";
import { KNOWN_ASSETS } from "../src/known.js";
import { scout } from "../src/scout.js";

const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const FAKE_USDC = "GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC"; // real fake found on mainnet
const FAKE_USDC_2 = "GDVUDCM5XFXOUZ3OWQLL6BRJU46TBEUESZ37YSNUPAFW2SKB2Z2CUSDC";
const CLAWBACK_GOLD = "GDYJT6F6X7JMJIXLBWPBVJQCLS264S4YQN2EU6S7YBX7NLJV3YCOSSOL";

describe("live mainnet", { timeout: 60_000 }, () => {
  it("registry issuers still declare the expected home_domain", async () => {
    const h = new Horizon();
    for (const k of KNOWN_ASSETS) expect((await h.get(`/accounts/${k.issuer}`)).home_domain, k.code).toBe(k.domain);
  });
  it("real USDC scores as legit", async () => {
    const r = await scout({ code: "USDC", issuer: CIRCLE });
    expect(r.verdict).toBe("likely-legit");
    expect(r.score).toBeGreaterThanOrEqual(85);
  });
  it("fake USDC issuers are flagged as scams", async () => {
    for (const issuer of [FAKE_USDC, FAKE_USDC_2]) {
      const r = await scout({ code: "USDC", issuer });
      expect(r.verdict).toBe("likely-scam");
      expect(r.findings.map((f) => f.id)).toContain("known.impersonation");
    }
  });
  it("clawback-enabled GOLD token is flagged", async () => {
    const r = await scout({ code: "GOLD", issuer: CLAWBACK_GOLD });
    expect(r.findings.map((f) => f.id)).toContain("issuer.clawback");
    expect(["high-risk", "likely-scam"]).toContain(r.verdict);
  });
  it("separates real from fake by a wide margin", async () => {
    const [good, bad] = await Promise.all([scout({ code: "USDC", issuer: CIRCLE }), scout({ code: "USDC", issuer: FAKE_USDC })]);
    expect(good.score - bad.score).toBeGreaterThan(80);
  });
});
