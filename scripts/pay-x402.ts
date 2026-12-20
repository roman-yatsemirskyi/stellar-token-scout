/**
 * Standard x402 client demo: an agent pays for one report with @x402/fetch + @x402/stellar (exact scheme).
 *   npx tsx scripts/pay-x402.ts CODE:ISSUER [server-url]
 * Uses the "agent" key from .testnet-keys.json (npm run keys) or AGENT_SECRET. Testnet only.
 */
import { readFileSync, existsSync } from "node:fs";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { verifyAttestation } from "../src/x402.js";

const [asset, base = "http://localhost:8787"] = process.argv.slice(2);
if (!asset) { console.error("usage: npx tsx scripts/pay-x402.ts CODE:ISSUER [server-url]"); process.exit(2); }
const secret = process.env.AGENT_SECRET ?? (existsSync(".testnet-keys.json") ? JSON.parse(readFileSync(".testnet-keys.json", "utf8")).agent.secret : "");
if (!secret) { console.error("No agent key: run `npm run keys` or set AGENT_SECRET"); process.exit(2); }

const signer = createEd25519Signer(secret, "stellar:testnet");
// The agent's own budget: it only ever pays in native XLM (its Soroban contract), at most 2 XLM per call.
const XLM_TESTNET_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const client = new x402Client()
  .register("stellar:*", new ExactStellarScheme(signer))
  .setSpendControls({ allowedAssets: [{ network: "stellar:testnet", asset: XLM_TESTNET_SAC, maxAmountPerPayment: "20000000" }] });
const payFetch = wrapFetchWithPayment(fetch, client);
const url = `${base}/api/x402/check?asset=${encodeURIComponent(asset)}`;

const first = await fetch(url);
console.log(`Without payment: HTTP ${first.status} (PAYMENT-REQUIRED header ${first.headers.get("payment-required") ? "present" : "missing"})`);
console.log(`Agent ${signer.address} pays with x402 (exact scheme, stellar:testnet)...`);
const res = await payFetch(url);
const body = await res.json();
if (!res.ok) { console.error(`HTTP ${res.status}`, body); process.exit(1); }
const receipt = res.headers.get("payment-response");
const settled = receipt ? decodePaymentResponseHeader(receipt) : null;
console.log(`HTTP ${res.status}. Settled on-chain: ${settled?.transaction ?? body.payment?.transaction}`);
console.log(`https://stellar.expert/explorer/testnet/tx/${settled?.transaction ?? body.payment?.transaction}`);
console.log(`Report: ${body.report.asset.code} score ${body.report.score}/100, verdict ${body.report.verdict}`);
console.log(`Attestation signature valid: ${verifyAttestation(body.report, body.attestation)} (signer ${body.attestation.publicKey})`);
if (process.env.SAVE_REPORT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.env.SAVE_REPORT, JSON.stringify(body, null, 2));
  console.log(`Saved the paid response to ${process.env.SAVE_REPORT}; paste it into ${base}/verify to check it independently.`);
}
