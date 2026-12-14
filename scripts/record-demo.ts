// Scouts one real mainnet asset, records the report hash in the testnet attestation registry, prints the tx hash.
// Usage: REGISTRY_CONTRACT_ID=C... npx tsx scripts/record-demo.ts [CODE:ISSUER]
import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { parseAsset, scout } from "../src/scout.js";
import { recordOnChain, registryConfigFromEnv, reportHash } from "../src/registry.js";

const cfg = registryConfigFromEnv();
if (!cfg) throw new Error("Set REGISTRY_CONTRACT_ID");
const signer = Keypair.fromSecret(JSON.parse(readFileSync(".testnet-keys.json", "utf8")).attestation.secret);
const asset = parseAsset(process.argv[2] ?? "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");
const report = await scout(asset);
const tx = await recordOnChain(cfg, signer, report);
console.log(JSON.stringify({ asset, score: report.score, verdict: report.verdict, reportHash: reportHash(report).toString("hex"), txHash: tx, attester: signer.publicKey() }, null, 2));
