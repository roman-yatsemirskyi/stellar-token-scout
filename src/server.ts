import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { Horizon, HORIZON_URLS } from "./horizon.js";
import { parseAsset, scout } from "./scout.js";
import { attest, decodePaymentHeader, requirements, verifyPayment, type X402Config } from "./x402.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;
const PORT = Number(env.PORT ?? 8787);
const paymentNetwork = (env.PAYMENT_NETWORK ?? "testnet") as "testnet" | "public";
const payTo = env.PAY_TO;
if (!payTo) {
  console.error("Set PAY_TO to the Stellar public key (G...) that receives payments. See .env.example");
  process.exit(1);
}
const cfg: X402Config = {
  payTo, priceXlm: env.PRICE_XLM ?? "1", network: paymentNetwork,
  secret: env.X402_SECRET ?? randomBytes(32).toString("hex"), ttlSeconds: 600,
};
const signer = env.ATTESTATION_SECRET ? Keypair.fromSecret(env.ATTESTATION_SECRET) : Keypair.random();
const paymentHorizon = new Horizon(HORIZON_URLS[paymentNetwork]);

// Replay protection, persisted so a restart does not re-open paid receipts.
const usedFile = join(root, "data", "used-payments.json");
const used = new Set<string>(existsSync(usedFile) ? JSON.parse(readFileSync(usedFile, "utf8")) : []);
const persist = () => { try { writeFileSync(usedFile, JSON.stringify([...used])); } catch { /* data dir missing: memory only */ } };

const hits = new Map<string, number[]>();
const rateLimited = (ip: string, max = 20) => {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > max;
};

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "x-payment" });
  res.end(JSON.stringify(body, null, 2));
};

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const ip = req.socket.remoteAddress ?? "?";
  if (req.method === "OPTIONS") return json(res, 204, {});
  if (url.pathname === "/" || url.pathname === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(readFileSync(join(root, "public", "index.html")));
  }
  if (url.pathname === "/api/health") return json(res, 200, { ok: true, paymentNetwork, payTo, priceXlm: cfg.priceXlm, attestationKey: signer.publicKey() });

  const assetParam = url.searchParams.get("asset") ?? "";
  if (url.pathname === "/api/free/check" || url.pathname === "/api/v1/check") {
    let asset;
    try { asset = parseAsset(assetParam); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
    const canon = `${asset.code}:${asset.issuer}`;

    if (url.pathname === "/api/free/check") {
      if (rateLimited(ip)) return json(res, 429, { error: "Rate limit: 20 checks per minute" });
      const r = await scout(asset);
      return json(res, 200, { asset: r.asset, score: r.score, grade: r.grade, verdict: r.verdict, summary: r.summary, findings: r.findings, unverified: r.unverified, paid: false });
    }

    // Paid, machine-readable endpoint (x402-style).
    const header = req.headers["x-payment"];
    if (typeof header !== "string") {
      return json(res, 402, requirements(cfg, canon, `${url.origin}${url.pathname}?asset=${canon}`));
    }
    const proof = decodePaymentHeader(header);
    if (!proof) return json(res, 400, { error: "Malformed X-PAYMENT header" });
    const v = await verifyPayment(cfg, paymentHorizon, canon, proof, used);
    if (!v.ok) return json(res, 402, { ...requirements(cfg, canon, `${url.origin}${url.pathname}?asset=${canon}`), error: v.reason });
    used.add(v.txHash); persist();
    const report = await scout(asset);
    res.setHeader("x-payment-response", Buffer.from(JSON.stringify({ success: true, txHash: v.txHash, network: `stellar-${cfg.network}` })).toString("base64"));
    return json(res, 200, { report, attestation: attest(report, signer), payment: { txHash: v.txHash, network: `stellar-${cfg.network}` } });
  }
  json(res, 404, { error: "not found" });
}

createServer((req, res) => handle(req, res).catch((e) => { console.error(e); json(res, 500, { error: "internal error" }); }))
  .listen(PORT, () => console.log(`Token Scout on http://localhost:${PORT}  (payments: stellar-${paymentNetwork} -> ${payTo})`));
