import { parseAsset, scout } from "./scout.js";
import { renderText } from "./render.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const network = args.includes("--testnet") ? "testnet" : "public";
const input = args.find((a) => !a.startsWith("--"));

if (!input) {
  console.error("Usage: npm run check -- CODE:ISSUER [--json] [--testnet]");
  process.exit(2);
}
try {
  const report = await scout(parseAsset(input), { network });
  console.log(json ? JSON.stringify(report, null, 2) : renderText(report));
  process.exit(report.verdict === "likely-legit" ? 0 : report.verdict === "caution" ? 1 : 3);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
}
