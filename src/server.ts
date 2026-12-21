import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { createApp, readFeed, readIndex, readVerify, readVerifySample } from "./app.js";
import { createFeed } from "./feed.js";
import { registryLookup } from "./verify.js";
import { Horizon, HORIZON_URLS } from "./horizon.js";
import { UsedStore } from "./store.js";
import { recordOnChain, registryConfigFromEnv } from "./registry.js";
import type { X402Config } from "./x402.js";
import { createStdX402 } from "./x402std.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;
const PORT = Number(env.PORT ?? 8787);
const network = (env.PAYMENT_NETWORK ?? "testnet") as "testnet" | "public";
const payTo = env.PAY_TO;

let cfg: X402Config | null = null;
if (payTo) {
  if (!StrKey.isValidEd25519PublicKey(payTo)) { console.error("PAY_TO is not a valid Stellar public key (G...)."); process.exit(1); }
  cfg = { payTo, priceXlm: env.PRICE_XLM ?? "1", network, secret: env.X402_SECRET ?? randomBytes(32).toString("hex"), ttlSeconds: 600 };
  if (!env.X402_SECRET) console.warn("[config] X402_SECRET not set: a random one is used, so outstanding payment challenges die on restart");
} else {
  console.warn("[config] PAY_TO not set: running in FREE mode. /api/free/check and the web UI work; the paid /api/v1/check route is disabled (HTTP 503).");
}

const used = new UsedStore(join(root, "data", "used-payments.json"));
const signer = env.ATTESTATION_SECRET ? Keypair.fromSecret(env.ATTESTATION_SECRET) : Keypair.random();

// Standard x402 v2 route: needs PAY_TO and a funded key that submits settlements (FACILITATOR_SECRET, else ATTESTATION_SECRET).
const facSecret = env.FACILITATOR_SECRET || env.ATTESTATION_SECRET;
const stdNetwork = network === "public" ? "stellar:pubnet" : "stellar:testnet";
const x402std = payTo && facSecret
  ? createStdX402({ network: stdNetwork, payTo, priceStroops: String(Math.round(Number(env.PRICE_XLM ?? "1") * 1e7)), facilitatorSecret: facSecret, rpcUrl: env.SOROBAN_RPC || undefined })
  : null;
if (!x402std) console.warn("[config] standard x402 route /api/x402/check disabled (needs PAY_TO and FACILITATOR_SECRET or ATTESTATION_SECRET)");

const regCfg = registryConfigFromEnv(env);
const registry = regCfg ? { contractId: regCfg.contractId, record: (r: import("./types.js").Report) => recordOnChain(regCfg, signer, r) } : null;

createApp({ x402: cfg, signer, registry, paymentHorizon: new Horizon(HORIZON_URLS[network]), used, indexHtml: readIndex(root), verifyHtml: readVerify(root), verifySample: readVerifySample(root), feed: env.FEED === "0" ? null : createFeed(), feedHtml: readFeed(root), verify: { trusted: [signer.publicKey(), ...(env.ATTESTERS ?? "").split(",").map((k) => k.trim()).filter(Boolean)], lookup: regCfg ? registryLookup(regCfg, signer.publicKey()) : undefined, contractId: regCfg?.contractId }, trustProxy: env.TRUST_PROXY === "1", x402std })
  .listen(PORT, () => console.log(`Token Scout on http://localhost:${PORT}  (${cfg ? `payments: stellar-${network} -> ${cfg.payTo}` : "free mode, no payments"})`));
