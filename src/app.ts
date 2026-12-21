import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { Horizon } from "./horizon.js";
import { parseAsset, scout as defaultScout } from "./scout.js";
import { RateLimiter, type UsedLike } from "./store.js";
import type { AssetRef, Report } from "./types.js";
import { guardTransaction } from "./guard.js";
import { ROUTE as STD_ROUTE, requestContext, type createStdX402 } from "./x402std.js";
import { verifyReport, type VerifyOptions } from "./verify.js";
import type { Feed } from "./feed.js";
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
  /** Standard x402 v2 route (GET /api/x402/check, exact scheme via @x402/stellar). Null/undefined disables it. */
  x402std?: ReturnType<typeof createStdX402> | null;
  /** Optional on-chain recorder (see registry.ts). Called after a paid report is issued; failures never affect the response. */
  registry?: { contractId: string; record: (report: Report) => Promise<string> } | null;
  /** Public report verification (POST /api/verify). Defaults to trusting only this server's signing key, no on-chain lookup. */
  verify?: Partial<VerifyOptions>;
  /** HTML of the /verify page. */
  verifyHtml?: string | (() => string);
  /** A real paid report (JSON text) served at GET /api/verify/sample so anyone can try /verify without paying. */
  verifySample?: string | (() => string);
  /** Live counterfeit feed (GET /api/feed) and its page (/feed). */
  feed?: { get(): Promise<Feed> } | null;
  feedHtml?: string | (() => string);
}

const json = (res: ServerResponse, code: number, body: unknown, extra: Record<string, string> = {}) => {
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "x-payment, payment-signature", "access-control-expose-headers": "payment-required, payment-response, x-payment-response", ...extra });
  res.end(code === 204 ? undefined : JSON.stringify(body, null, 2));
};

/**
 * The rate-limit key. Behind a reverse proxy every request arrives from the proxy's address, which would put all
 * users in one bucket, so with trustProxy the client address comes from the proxy's headers: CF-Connecting-IP /
 * True-Client-IP (set by Cloudflare, which fronts Render, and overwritten if a client sends them), else the first
 * X-Forwarded-For entry. Without trustProxy those headers are ignored because any client could forge them.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    for (const h of ["cf-connecting-ip", "true-client-ip", "x-forwarded-for"]) {
      const v = String(req.headers[h] ?? "").split(",")[0].trim();
      if (v) return v;
    }
  }
  return req.socket.remoteAddress ?? "?";
}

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
    const ip = clientIp(req, !!opts.trustProxy);
    if (req.method === "OPTIONS") return json(res, 204, {});
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(typeof opts.indexHtml === "function" ? opts.indexHtml() : opts.indexHtml);
    }
    if (url.pathname === "/verify" && opts.verifyHtml) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(typeof opts.verifyHtml === "function" ? opts.verifyHtml() : opts.verifyHtml);
    }
    if (url.pathname === "/api/verify/sample" && opts.verifySample) {
      res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "public, max-age=3600" });
      return res.end(typeof opts.verifySample === "function" ? opts.verifySample() : opts.verifySample);
    }
    if (url.pathname === "/feed" && opts.feedHtml) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(typeof opts.feedHtml === "function" ? opts.feedHtml() : opts.feedHtml);
    }
    if (url.pathname === "/api/feed") {
      if (!opts.feed) return json(res, 503, { error: "The counterfeit feed is not enabled on this server" });
      if (limiter.limited(`free:${ip}`, freeMax)) return json(res, 429, { error: `Rate limit: ${freeMax} requests per minute. Try again in a minute.` }, { "retry-after": "60" });
      try { return json(res, 200, await opts.feed.get(), { "cache-control": "public, max-age=300" }); }
      catch (e) { return json(res, 503, { error: `Feed unavailable: ${e instanceof Error ? e.message : String(e)}` }); }
    }
    if (url.pathname === "/api/verify") {
      if (req.method !== "POST") return json(res, 405, { error: "POST the JSON returned by the paid route: {\"report\": {...}, \"attestation\": {...}}" }, { allow: "POST" });
      if (limiter.limited(`free:${ip}`, freeMax)) return json(res, 429, { error: `Rate limit: ${freeMax} checks per minute. Try again in a minute.` }, { "retry-after": "60" });
      let body: unknown;
      try { body = JSON.parse(await readBody(req, 256 * 1024)); }
      catch (e) {
        if (e instanceof Error && e.message.startsWith("Body too large")) return json(res, 413, { error: e.message }, { connection: "close" });
        return json(res, 400, { error: "Body must be the JSON returned by the paid route" });
      }
      const vo: VerifyOptions = { trusted: opts.verify?.trusted ?? [signer.publicKey()], lookup: opts.verify?.lookup, contractId: opts.verify?.contractId };
      try { return json(res, 200, await verifyReport(body as never, vo)); }
      catch (e) { return json(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
    }
    if (url.pathname === "/api/health") {
      return json(res, 200, {
        ok: true, paidEnabled: !!cfg, paymentNetwork: cfg?.network ?? null, payTo: cfg?.payTo ?? null,
        priceXlm: cfg?.priceXlm ?? null, attestationKey: signer.publicKey(),
      });
    }

    if (url.pathname === "/api/free/guard") {
      if (req.method !== "POST") return json(res, 405, { error: "POST a JSON body {\"xdr\": \"<base64 transaction envelope>\"}" }, { allow: "POST" });
      if (limiter.limited(`free:${ip}`, freeMax)) return json(res, 429, { error: `Rate limit: ${freeMax} checks per minute. Try again in a minute.` }, { "retry-after": "60" });
      let xdr = "";
      try { xdr = String(JSON.parse(await readBody(req, 64 * 1024)).xdr ?? ""); }
      catch (e) {
        if (e instanceof Error && e.message.startsWith("Body too large")) return json(res, 413, { error: e.message }, { connection: "close" });
        return json(res, 400, { error: "Body must be JSON: {\"xdr\": \"<base64 transaction envelope>\"}" });
      }
      if (!xdr) return json(res, 400, { error: "Missing xdr: the base64 transaction envelope to check before signing" });
      try { return json(res, 200, await guardTransaction(xdr, { scout: scoutFn })); }
      catch (e) { return json(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
    }
    if (url.pathname !== "/api/free/check" && url.pathname !== "/api/v1/check" && url.pathname !== STD_ROUTE) return json(res, 404, { error: "not found" });
    const assetParam = url.searchParams.get("asset") ?? "";
    let asset: AssetRef;
    try { asset = parseAsset(assetParam); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
    const canon = `${asset.code}:${asset.issuer}`;

    if (url.pathname === "/api/free/check") {
      if (limiter.limited(`free:${ip}`, freeMax)) return json(res, 429, { error: `Rate limit: ${freeMax} checks per minute. Try again in a minute.` }, { "retry-after": "60" });
      const r = await scoutFn(asset);
      return json(res, 200, { asset: r.asset, score: r.score, grade: r.grade, verdict: r.verdict, summary: r.summary, findings: r.findings, unverified: r.unverified, paid: false });
    }

    if (url.pathname === STD_ROUTE) {
      const std = opts.x402std;
      if (!std) return json(res, 503, { error: "The standard x402 route is disabled on this server (PAY_TO or the facilitator key is not configured). Use /api/free/check." });
      if (limiter.limited(`paid:${ip}`, paidMax)) return json(res, 429, { error: `Rate limit: ${paidMax} requests per minute. Try again in a minute.` }, { "retry-after": "60" });
      await std.init();
      const ctx = requestContext(req, url);
      const r = await std.http.processHTTPRequest(ctx);
      const send = (i: { status: number; headers: Record<string, string>; body?: unknown; isHtml?: boolean }, extra: Record<string, string> = {}) => {
        if (i.isHtml) { res.writeHead(i.status, { "content-type": "text/html; charset=utf-8", ...i.headers, ...extra }); return res.end(String(i.body ?? "")); }
        return json(res, i.status, i.body ?? {}, { ...i.headers, ...extra });
      };
      if (r.type === "payment-error") return send(r.response);
      if (r.type !== "payment-verified") return json(res, 500, { error: "payment state not recognized" });
      let report: Report;
      try {
        report = await scoutFn(asset);
      } catch (e) {
        console.error("[x402] report failed before settlement, payment not submitted:", e instanceof Error ? e.message : e);
        return json(res, 503, { error: "The report could not be produced right now. Your payment was NOT submitted; retry the request." }, { "retry-after": "10" });
      }
      const s = await std.http.processSettlement(r.paymentPayload, r.paymentRequirements, r.declaredExtensions, { request: ctx });
      if (!s.success) return send(s.response, s.headers);
      if (opts.registry) opts.registry.record(report).then((h) => console.log(`[registry] recorded on-chain: ${h}`), (e) => console.error("[registry] record failed:", e instanceof Error ? e.message : e));
      return json(res, 200, { report, attestation: attest(report, signer), ...(opts.registry ? { registry: { contractId: opts.registry.contractId, status: "submitted" } } : {}), payment: { transaction: s.transaction, network: s.network, payer: s.payer } }, s.headers);
    }

    // Paid, machine-readable endpoint (x402-style, native payment + memo; kept for compatibility).
    if (!cfg || !opts.paymentHorizon) {
      return json(res, 503, { error: "Paid endpoint is disabled on this server (PAY_TO is not configured). Use /api/free/check." });
    }
    if (limiter.limited(`paid:${ip}`, paidMax)) return json(res, 429, { error: `Rate limit: ${paidMax} requests per minute. Try again in a minute.` }, { "retry-after": "60" });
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
    let report: Report;
    try {
      report = await scoutFn(asset);
    } catch (e) {
      // Never take money without delivering: un-spend the payment so the same X-PAYMENT can be retried.
      used.delete(v.txHash);
      console.error("[paid] report failed, payment released:", e instanceof Error ? e.message : e);
      return json(res, 503, { error: "The report could not be produced right now. Your payment was NOT consumed: retry the same request with the same X-PAYMENT header.", payment: { txHash: v.txHash, consumed: false } }, { "retry-after": "10" });
    }
    used.save();
    res.setHeader("x-payment-response", Buffer.from(JSON.stringify({ success: true, txHash: v.txHash, network: `stellar-${cfg.network}` })).toString("base64"));
    if (opts.registry) opts.registry.record(report).then((h) => console.log(`[registry] recorded on-chain: ${h}`), (e) => console.error("[registry] record failed:", e instanceof Error ? e.message : e));
    return json(res, 200, { report, attestation: attest(report, signer), ...(opts.registry ? { registry: { contractId: opts.registry.contractId, status: "submitted" } } : {}), payment: { txHash: v.txHash, network: `stellar-${cfg.network}` } });
  }

  return createServer((req, res) => handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, 500, { error: "internal error" }); else res.end(); }));
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { size += c.length; if (size > max) { req.pause(); reject(new Error(`Body too large (max ${max} bytes)`)); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export const readIndex = (root: string) => () => readFileSync(`${root}/public/index.html`, "utf8");
export const readVerify = (root: string) => () => readFileSync(`${root}/public/verify.html`, "utf8");
export const readVerifySample = (root: string) => () => readFileSync(`${root}/docs/samples/paid-report-edescript.json`, "utf8");
export const readFeed = (root: string) => () => readFileSync(`${root}/public/feed.html`, "utf8");
