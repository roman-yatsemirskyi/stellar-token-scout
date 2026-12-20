import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { Horizon } from "./horizon.js";
import { parseAsset, scout as defaultScout } from "./scout.js";
import { RateLimiter, type UsedLike } from "./store.js";
import type { AssetRef, Report } from "./types.js";
import { attest, claimPayment, decodePaymentHeader, requirements, type X402Config } from "./x402.js";

export interface AppOptions {
  /** Payment config; null/undefined disables the paid route (free checks and the web UI still work). */
  x402?: X402Config | null;
  signer: Keypair;
  paymentHorizon?: Horizon;
  used: UsedLike;
  indexHtml: string | (() => string);
  scout?: (asset: AssetRef) => Promise<Report>;
  freeLimitPerMinute?: number;
  paidLimitPerMinute?: number;
  /** Trust X-Forwarded-Proto from a TLS-terminating reverse proxy (set TRUST_PROXY=1 on Render etc.). */
  trustProxy?: boolean;
  /** Optional on-chain recorder (see registry.ts). Called after a paid report is issued; failures never affect the response. */
  registry?: { contractId: string; record: (report: Report) => Promise<string> } | null;
}

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "x-payment" });
  res.end(code === 204 ? undefined : JSON.stringify(body, null, 2));
};

export function createApp(opts: AppOptions): Server {
  const { x402: cfg, signer, used } = opts;
  const scoutFn = opts.scout ?? ((a: AssetRef) => defaultScout(a));
  const limiter = new RateLimiter();
  const freeMax = opts.freeLimitPerMinute ?? 20;
  const paidMax = opts.paidLimitPerMinute ?? 60;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Behind a TLS-terminating proxy (Render, Fly, etc.) the socket is plain HTTP; trust the
    // forwarded scheme only when TRUST_PROXY=1 so the x402 resource URL matches what the client used.
    const fwd = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
    const scheme = opts.trustProxy && (fwd === "https" || fwd === "http") ? fwd : "http";
    const url = new URL(req.url ?? "/", `${scheme}://${req.headers.host ?? "localhost"}`);
    const ip = req.socket.remoteAddress ?? "?";
    if (req.method === "OPTIONS") return json(res, 204, {});
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(typeof opts.indexHtml === "function" ? opts.indexHtml() : opts.indexHtml);
    }
    if (url.pathname === "/api/health") {
      return json(res, 200, {
        ok: true, paidEnabled: !!cfg, paymentNetwork: cfg?.network ?? null, payTo: cfg?.payTo ?? null,
        priceXlm: cfg?.priceXlm ?? null, attestationKey: signer.publicKey(),
      });
    }

    if (url.pathname !== "/api/free/check" && url.pathname !== "/api/v1/check") return json(res, 404, { error: "not found" });
    const assetParam = url.searchParams.get("asset") ?? "";
    let asset: AssetRef;
    try { asset = parseAsset(assetParam); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
    const canon = `${asset.code}:${asset.issuer}`;

    if (url.pathname === "/api/free/check") {
      if (limiter.limited(`free:${ip}`, freeMax)) return json(res, 429, { error: `Rate limit: ${freeMax} checks per minute` });
      const r = await scoutFn(asset);
      return json(res, 200, { asset: r.asset, score: r.score, grade: r.grade, verdict: r.verdict, summary: r.summary, findings: r.findings, unverified: r.unverified, paid: false });
    }

    // Paid, machine-readable endpoint (x402-style).
    if (!cfg || !opts.paymentHorizon) {
      return json(res, 503, { error: "Paid endpoint is disabled on this server (PAY_TO is not configured). Use /api/free/check." });
    }
    if (limiter.limited(`paid:${ip}`, paidMax)) return json(res, 429, { error: `Rate limit: ${paidMax} requests per minute` });
    const payer = url.searchParams.get("payer") ?? "";
    if (!StrKey.isValidEd25519PublicKey(payer)) {
      return json(res, 400, { error: "Query parameter payer=G... (the Stellar account that will send the payment) is required; the payment challenge is bound to it." });
    }
    const resource = `${url.origin}${url.pathname}?asset=${canon}&payer=${payer}`;
    const header = req.headers["x-payment"];
    if (typeof header !== "string") return json(res, 402, requirements(cfg, canon, resource, payer));
    const proof = decodePaymentHeader(header);
    if (!proof) return json(res, 400, { error: "Malformed X-PAYMENT header" });
    // claimPayment reserves the tx hash synchronously before any await (no replay race) and rolls back on failure.
    const v = await claimPayment(cfg, opts.paymentHorizon, canon, proof, used);
    if (!v.ok) return json(res, 402, { ...requirements(cfg, canon, resource, payer), error: v.reason });
    used.save();
    const report = await scoutFn(asset);
    res.setHeader("x-payment-response", Buffer.from(JSON.stringify({ success: true, txHash: v.txHash, network: `stellar-${cfg.network}` })).toString("base64"));
    if (opts.registry) opts.registry.record(report).then((h) => console.log(`[registry] recorded on-chain: ${h}`), (e) => console.error("[registry] record failed:", e instanceof Error ? e.message : e));
    return json(res, 200, { report, attestation: attest(report, signer), ...(opts.registry ? { registry: { contractId: opts.registry.contractId, status: "submitted" } } : {}), payment: { txHash: v.txHash, network: `stellar-${cfg.network}` } });
  }

  return createServer((req, res) => handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, 500, { error: "internal error" }); else res.end(); }));
}

export const readIndex = (root: string) => () => readFileSync(`${root}/public/index.html`, "utf8");
