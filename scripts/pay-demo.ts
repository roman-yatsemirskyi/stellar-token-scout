// Agent-side demo: calls the paid endpoint, pays the 402 challenge on Stellar TESTNET, retries, verifies the attestation.
// Usage: npm run demo:pay -- CODE:ISSUER [serverUrl]
import { readFileSync } from "node:fs";
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { verifyAttestation } from "../src/x402.js";

const asset = process.argv[2];
const server = process.argv[3] ?? "http://localhost:8787";
if (!asset) { console.error("Usage: npm run demo:pay -- CODE:ISSUER [serverUrl]"); process.exit(2); }
const agent = Keypair.fromSecret(JSON.parse(readFileSync(".testnet-keys.json", "utf8")).agent.secret);
const url = `${server}/api/v1/check?asset=${asset}&payer=${agent.publicKey()}`;

const first = await fetch(url);
if (first.status !== 402) throw new Error(`expected 402, got ${first.status}`);
const req = (await first.json()).accepts[0];
console.log(`402 Payment required: ${req.maxAmountRequired} XLM on ${req.network} -> ${req.payTo}`);

const hz = new Horizon.Server("https://horizon-testnet.stellar.org");
const acct = await hz.loadAccount(agent.publicKey());
const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: req.payTo, asset: Asset.native(), amount: req.maxAmountRequired }))
  .addMemo(Memo.hash(req.memo))
  .setTimeout(120).build();
tx.sign(agent);
const sent = await hz.submitTransaction(tx);
console.log(`Paid. Testnet tx: ${sent.hash}\nhttps://stellar.expert/explorer/testnet/tx/${sent.hash}`);

const proof = Buffer.from(JSON.stringify({ txHash: sent.hash, expiresAt: req.expiresAt, nonce: req.nonce })).toString("base64");
const paid = await fetch(url, { headers: { "x-payment": proof } });
const body = await paid.json();
if (paid.status !== 200) throw new Error(`paid request failed: ${paid.status} ${JSON.stringify(body)}`);
console.log(`Report: ${body.report.asset.code} score ${body.report.score}/100, verdict ${body.report.verdict}`);
console.log(`Attestation signature valid: ${verifyAttestation(body.report, body.attestation)} (signer ${body.attestation.publicKey})`);

const replay = await fetch(url, { headers: { "x-payment": proof } });
console.log(`Replay of the same payment -> HTTP ${replay.status} (expected 402)`);
