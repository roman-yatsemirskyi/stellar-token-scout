import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { createApp, readIndex } from "./app.js";
import { Horizon, HORIZON_URLS } from "./horizon.js";
import { UsedStore } from "./store.js";
import { recordOnChain, registryConfigFromEnv } from "./registry.js";
import type { X402Config } from "./x402.js";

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

const regCfg = registryConfigFromEnv(env);
const registry = regCfg ? { contractId: regCfg.contractId, record: (r: import("./types.js").Report) => recordOnChain(regCfg, signer, r) } : null;

createApp({ x402: cfg, signer, registry, paymentHorizon: new Horizon(HORIZON_URLS[network]), used, indexHtml: readIndex(root), trustProxy: env.TRUST_PROXY === "1" })
  .listen(PORT, () => console.log(`Token Scout on http://localhost:${PORT}  (${cfg ? `payments: stellar-${network} -> ${cfg.payTo}` : "free mode, no payments"})`));
