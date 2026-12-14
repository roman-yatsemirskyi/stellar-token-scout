import { parseAsset, scout } from "./scout.js";
import { renderText } from "./render.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const network = args.includes("--testnet") ? "testnet" : "public";
// Everything that is not a flag is part of the asset, so both `USDC:G...` and `USDC G...` work.
const input = args.filter((a) => !a.startsWith("--")).join(" ");

if (!input) {
  console.error("Usage: npm run check -- CODE:ISSUER [--json] [--testnet]\n       npm run check -- CODE ISSUER");
  process.exit(2);
}
try {
  const report = await scout(parseAsset(input), { network });
  console.log(json ? JSON.stringify(report, null, 2) : renderText(report));
  process.exit(report.verdict === "likely-legit" ? 0 : report.verdict === "caution" ? 1 : 3);
} catch (e) {
  console.error(`Error: ${e instanceof Error ? e.message : e}`);
  process.exit(2);
}
