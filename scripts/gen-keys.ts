// Generates a throwaway TESTNET keypair, funds it via Friendbot, and stores it in .testnet-keys.json (git-ignored).
import { existsSync, writeFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";

const file = ".testnet-keys.json";
if (existsSync(file)) { console.log(`${file} already exists; not overwriting.`); process.exit(0); }
const make = async (label: string) => {
  const kp = Keypair.random();
  const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${label}: ${res.status}`);
  return { label, publicKey: kp.publicKey(), secret: kp.secret() };
};
const keys = { merchant: await make("merchant"), agent: await make("agent"), attestation: await make("attestation") };
writeFileSync(file, JSON.stringify(keys, null, 2));
console.log("Testnet keys written to .testnet-keys.json (never commit it).");
console.log("PAY_TO=" + keys.merchant.publicKey);
