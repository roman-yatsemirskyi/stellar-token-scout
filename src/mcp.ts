/**
 * MCP server (stdio) so an AI agent such as Claude Code can use Token Scout as a tool.
 *   claude mcp add stellar-token-scout -- npx -y tsx /path/to/stellar-token-scout/src/mcp.ts
 * Tools:
 *   check_stellar_asset       free risk report for CODE:ISSUER (runs the checks locally against mainnet Horizon)
 *   guard_stellar_transaction pre-sign check of a transaction envelope (XDR): sign / review / warn / block
 *   list_counterfeits         live look-alike issuers of registered codes (USDC, PYUSD, AQUA...) on mainnet
 *   buy_signed_report         pays the hosted service over standard x402 (testnet XLM) and returns its signed report;
 *                             needs AGENT_SECRET (testnet key) and optionally SCOUT_URL
 * Nothing is written to stdout except MCP messages.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { parseAsset, scout } from "./scout.js";
import { guardTransaction } from "./guard.js";
import { createFeed, type Feed } from "./feed.js";
import type { Report } from "./types.js";

const SCOUT_URL = process.env.SCOUT_URL ?? "https://stellar-token-scout.onrender.com";
const XLM_TESTNET_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export function reportText(r: Report): string {
  const lines = [`${r.asset.code}:${r.asset.issuer}`, `Score ${r.score}/100 (grade ${r.grade}), verdict: ${r.verdict}`, r.summary, "", "Findings:"];
  for (const f of r.findings) lines.push(`- [${f.severity}] ${f.title}`);
  if (r.unverified.length) lines.push("", "Could not verify:", ...r.unverified.map((u) => `- ${u}`));
  return lines.join("\n");
}

const server = new McpServer({ name: "stellar-token-scout", version: "1.2.0" });

server.registerTool("check_stellar_asset", {
  title: "Check a Stellar asset for scams",
  description: "Risk report for a Stellar asset given as CODE:ISSUER: impersonation of known assets, scam reports (Stellar Expert directory), issuer flags (clawback/freeze), stellar.toml (SEP-1), whether holders can actually sell it for XLM, holder concentration. Returns a 0-100 score, a verdict (likely-legit / caution / high-risk / likely-scam) and the reasons. Use it before buying, accepting, adding a trustline to, or routing through any non-XLM Stellar asset.",
  inputSchema: { asset: z.string().describe("CODE:ISSUER, e.g. USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN") },
}, async ({ asset }) => {
  try {
    const r = await scout(parseAsset(asset));
    return { content: [{ type: "text", text: reportText(r) }], structuredContent: { report: r as unknown as Record<string, unknown> } };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
  }
});

server.registerTool("guard_stellar_transaction", {
  title: "Check a Stellar transaction before signing",
  description: "Pre-sign safety check for a Stellar mainnet transaction envelope (base64 XDR). Finds every asset it touches and checks each one, and flags operations that hand over the account (adding a signer, removing the master key, account merge, threshold changes); Soroban contract calls (token approve/transfer) and operations it cannot analyse are never answered with allow. Answers allow / review / warn / block with reasons. Call this BEFORE signing any transaction you did not build yourself.",
  inputSchema: { xdr: z.string().describe("Base64 transaction envelope (unsigned or signed)") },
}, async ({ xdr }) => {
  try {
    const g = await guardTransaction(xdr, { scout: (a) => scout(a) });
    const lines = [`Decision: ${g.decision.toUpperCase()}`, g.summary, "", `Assets (${g.assets.length}):`, ...g.assets.map((a) => `- ${a.asset.code}:${a.asset.issuer} -> ${a.verdict ?? "unverified"}${a.score !== null ? ` (${a.score}/100)` : ""}`)];
    if (g.issues.length) lines.push("", "Operation issues:", ...g.issues.map((i) => `- op #${i.operation} ${i.type} [${i.severity}]: ${i.message}`));
    return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: g as unknown as Record<string, unknown> };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
  }
});

const localFeed = createFeed();
server.registerTool("list_counterfeits", {
  title: "List live counterfeit Stellar assets",
  description: "Live list of look-alike issuers of registered Stellar asset codes on mainnet (USDC, PYUSD, AQUA, yXLM, SHX, ...), ranked by holders plus pending airdrops, with Stellar Expert scam tags for the top entries. Use it to warn a user, to block-list issuers, or to explain that a code alone (\"USDC\") never identifies an asset.",
  inputSchema: { code: z.string().optional().describe("Only this asset code, e.g. USDC"), limit: z.number().int().min(1).max(10).optional().describe("Entries per code (default 5)") },
}, async ({ code, limit }) => {
  try {
    let f: Feed;
    try { const r = await fetch(`${SCOUT_URL}/api/feed`, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); f = (await r.json()) as Feed; }
    catch { f = await localFeed.get(); }
    const brands = f.brands.filter((b) => !code || b.code.toLowerCase() === code.toLowerCase());
    if (!brands.length) return { isError: true, content: [{ type: "text", text: `No registered brand code ${code}. Known: ${f.brands.map((b) => b.code).join(", ")}` }] };
    const lines = [`Generated ${f.generatedAt}: ${f.totals.impostorIssuers} look-alike issuers hold ${f.totals.accountsReached} trustlines (one account can hold several).`];
    for (const b of brands) {
      lines.push("", `${b.code}: ${b.impostors} look-alike issuers, ${b.accountsReached} trustlines (official: ${b.official.name}, ${b.official.issuer})`);
      for (const x of b.top.slice(0, limit ?? 5)) lines.push(`- ${x.issuer}: ${x.holders} holders, ${x.claimableBalances} pending airdrops${x.directory ? `, directory: ${x.directory.status}${x.directory.name ? ` (${x.directory.name})` : ""}` : ""}`);
    }
    lines.push("", f.note);
    return { content: [{ type: "text", text: lines.join("\n") }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
  }
});

server.registerTool("buy_signed_report", {
  title: "Buy a signed report (x402, testnet XLM)",
  description: "Pays the hosted Token Scout service with the standard x402 protocol (exact scheme on Stellar testnet, 1 XLM, at most 2 XLM) and returns its report with an Ed25519 attestation and the settlement transaction. Use when a signed, third-party-verifiable result is needed. Requires AGENT_SECRET (a funded TESTNET key) in the MCP server environment.",
  inputSchema: { asset: z.string().describe("CODE:ISSUER") },
}, async ({ asset }) => {
  const secret = process.env.AGENT_SECRET;
  if (!secret) return { isError: true, content: [{ type: "text", text: "AGENT_SECRET is not set for this MCP server, so it cannot pay. Use check_stellar_asset for a free report." }] };
  try {
    const a = parseAsset(asset);
    const { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } = await import("@x402/fetch");
    const { createEd25519Signer } = await import("@x402/stellar");
    const { ExactStellarScheme } = await import("@x402/stellar/exact/client");
    const client = new x402Client()
      .register("stellar:*", new ExactStellarScheme(createEd25519Signer(secret, "stellar:testnet")))
      .setSpendControls({ allowedAssets: [{ network: "stellar:testnet", asset: XLM_TESTNET_SAC, maxAmountPerPayment: "20000000" }] });
    const res = await wrapFetchWithPayment(fetch, client)(`${SCOUT_URL}/api/x402/check?asset=${encodeURIComponent(`${a.code}:${a.issuer}`)}`);
    const body = await res.json();
    if (!res.ok) return { isError: true, content: [{ type: "text", text: `HTTP ${res.status}: ${JSON.stringify(body)}` }] };
    const h = res.headers.get("payment-response");
    const tx = (h ? decodePaymentResponseHeader(h).transaction : undefined) ?? body.payment?.transaction;
    const text = [reportText(body.report), "", `Paid 1 XLM on Stellar testnet via x402: https://stellar.expert/explorer/testnet/tx/${tx}`, `Attestation: ed25519 by ${body.attestation.publicKey}, sha256 ${body.attestation.sha256}`].join("\n");
    return { content: [{ type: "text", text }], structuredContent: body };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
  }
});

await server.connect(new StdioServerTransport());
