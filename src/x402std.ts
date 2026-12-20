import type { IncomingMessage } from "node:http";
import { Asset, Networks } from "@stellar/stellar-sdk";
import { x402ResourceServer, x402HTTPResourceServer, type FacilitatorClient, type HTTPAdapter, type HTTPRequestContext } from "@x402/core/server";
import { x402Facilitator } from "@x402/core/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ServerScheme } from "@x402/stellar/exact/server";
import { ExactStellarScheme as FacilitatorScheme } from "@x402/stellar/exact/facilitator";

/**
 * Standard x402 v2 ("exact" scheme on Stellar, @x402/stellar): the agent signs a Soroban authorization for one
 * SEP-41 token transfer, the facilitator submits it and pays the fee. Price is charged in native XLM through its
 * Stellar Asset Contract, so an agent needs nothing but an XLM balance (no trustline, no USDC faucet).
 *
 * Settlement happens only after the report was produced: a failed report means the payment is never submitted.
 */
export const ROUTE = "/api/x402/check";
export type StdNetwork = "stellar:testnet" | "stellar:pubnet";

export interface StdX402Config {
  network: StdNetwork;
  payTo: string;
  /** Price in stroops of XLM (1 XLM = 10,000,000). */
  priceStroops: string;
  /** Secret key of the account that submits settlements and pays their fees (must hold XLM). */
  facilitatorSecret: string;
  /** Soroban RPC URL; required for pubnet. */
  rpcUrl?: string;
  /** Optional remote facilitator instead of the built-in one (anything implementing verify/settle/getSupported). */
  facilitator?: FacilitatorClient;
}

export const xlmContract = (network: StdNetwork) => Asset.native().contractId(network === "stellar:pubnet" ? Networks.PUBLIC : Networks.TESTNET);

export function createStdX402(cfg: StdX402Config) {
  let facilitator = cfg.facilitator;
  if (!facilitator) {
    const fac = new x402Facilitator().register(
      cfg.network,
      new FacilitatorScheme([createEd25519Signer(cfg.facilitatorSecret, cfg.network)], cfg.rpcUrl ? { rpcConfig: { url: cfg.rpcUrl } } : undefined),
    );
    facilitator = {
      verify: (p, r) => fac.verify(p, r),
      settle: (p, r) => fac.settle(p, r),
      getSupported: async () => fac.getSupported() as Awaited<ReturnType<FacilitatorClient["getSupported"]>>,
    };
  }
  const resourceServer = new x402ResourceServer(facilitator).register(cfg.network, new ServerScheme());
  const http = new x402HTTPResourceServer(resourceServer, {
    [`GET ${ROUTE}`]: {
      accepts: { scheme: "exact", network: cfg.network, payTo: cfg.payTo, price: { asset: xlmContract(cfg.network), amount: cfg.priceStroops } },
      description: "Stellar Token Scout: scam/impersonation risk report for one Stellar asset (CODE:ISSUER), with an Ed25519 attestation",
      mimeType: "application/json",
      serviceName: "Stellar Token Scout",
    },
  });
  let ready: Promise<void> | null = null;
  const init = () => (ready ??= http.initialize().catch((e) => { ready = null; throw e; }));
  return { http, init };
}

export function requestContext(req: IncomingMessage, url: URL): HTTPRequestContext {
  const header = (n: string) => { const v = req.headers[n.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };
  const adapter: HTTPAdapter = {
    getHeader: header,
    getMethod: () => req.method ?? "GET",
    getPath: () => url.pathname,
    getUrl: () => url.toString(),
    getAcceptHeader: () => header("accept") ?? "",
    getUserAgent: () => header("user-agent") ?? "",
    getQueryParams: () => Object.fromEntries(url.searchParams),
  };
  return { adapter, path: url.pathname, method: req.method ?? "GET", paymentHeader: header("payment-signature") ?? header("x-payment") };
}
