import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

// Starts the real MCP server over stdio, exactly as Claude Code would, and calls tools that need no network.
describe("MCP server", () => {
  it("lists the four tools and blocks an account-takeover transaction", async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/mcp.ts"], env: { ...process.env, AGENT_SECRET: "" } as Record<string, string> });
    const client = new Client({ name: "test", version: "1" });
    await client.connect(transport);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual(["buy_signed_report", "check_stellar_asset", "guard_stellar_transaction", "list_counterfeits"]);

      const user = Keypair.random().publicKey(), attacker = Keypair.random().publicKey();
      const xdr = new TransactionBuilder(new Account(user, "1"), { fee: "100", networkPassphrase: Networks.PUBLIC }).setTimeout(60)
        .addOperation(Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 1 } })).build().toXDR();
      const g = await client.callTool({ name: "guard_stellar_transaction", arguments: { xdr } });
      expect((g.content as Array<{ text: string }>)[0].text).toMatch(/Decision: BLOCK[\s\S]*signer/);

      const bad = await client.callTool({ name: "check_stellar_asset", arguments: { asset: "USDC" } });
      expect(bad.isError).toBe(true);
      const pay = await client.callTool({ name: "buy_signed_report", arguments: { asset: "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" } });
      expect((pay.content as Array<{ text: string }>)[0].text).toMatch(/AGENT_SECRET is not set/);
    } finally {
      await client.close();
    }
  }, 60_000);
});
