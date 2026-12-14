import { assetParams } from "../horizon.js";
import type { Context, Finding } from "../types.js";

const TEST_AMOUNT = 100; // units of the asset used for the exit simulation

/** Adoption, liquidity, exit simulation and trading-pattern checks. */
export async function checkMarket(ctx: Context): Promise<Finding[]> {
  const { asset, horizon, now } = ctx;
  const out: Finding[] = [];
  const rec = (await horizon.get("/assets", { asset_code: asset.code, asset_issuer: asset.issuer, limit: 1 }))._embedded?.records?.[0];

  if (!rec) {
    out.push({
      id: "market.no_holders", severity: "high", points: 25,
      title: "Nobody holds this asset",
      detail: "Horizon has no record of a trustline for this code + issuer pair.",
    });
    return out;
  }
  const holders: number = rec.accounts?.authorized ?? 0;
  const pools: number = rec.num_liquidity_pools ?? 0;
  const claimable: number = rec.num_claimable_balances ?? 0;

  if (holders < 10) {
    out.push({ id: "market.holders", severity: "high", points: 25, title: `Only ${holders} holder(s)`, detail: "A handful of accounts hold this asset, so a price is meaningless.", evidence: { holders } });
  } else if (holders < 100) {
    out.push({ id: "market.holders", severity: "medium", points: 12, title: `${holders} holders`, detail: "Very small holder base.", evidence: { holders } });
  } else if (holders >= 10_000) {
    out.push({ id: "market.holders", severity: "positive", points: -10, title: `${holders.toLocaleString("en-US")} holders`, detail: "Broad adoption is hard to fake.", evidence: { holders } });
  } else if (holders >= 1_000) {
    out.push({ id: "market.holders", severity: "positive", points: -5, title: `${holders.toLocaleString("en-US")} holders`, detail: "Healthy holder base.", evidence: { holders } });
  }

  // Airdrop-spam signature: many pending claimable balances relative to real holders.
  if (claimable >= 50 && claimable > holders) {
    out.push({ id: "market.claimable_spam", severity: "medium", points: 10, title: `${claimable} unclaimed claimable balances`, detail: "More claimable balances than holders: typical of unsolicited airdrop spam pushing people to a phishing site.", evidence: { claimable, holders } });
  }

  // Holder concentration (only exact for small assets; Horizon cannot sort by balance).
  if (holders > 0 && holders <= 200) {
    try {
      const accts = (await horizon.get("/accounts", { asset: `${asset.code}:${asset.issuer}`, limit: 200 }))._embedded?.records ?? [];
      const bal = accts.map((a: any) => Number(a.balances.find((b: any) => b.asset_code === asset.code && b.asset_issuer === asset.issuer)?.balance ?? 0)).sort((a: number, b: number) => b - a);
      const total = bal.reduce((s: number, x: number) => s + x, 0);
      if (total > 0 && bal.length >= 2) {
        const top = bal[0] / total;
        if (top >= 0.9) out.push({ id: "market.concentration", severity: "high", points: 20, title: `One wallet holds ${(top * 100).toFixed(0)}% of supply`, detail: "A single holder can dump the whole float.", evidence: { topShare: top } });
        else if (top >= 0.6) out.push({ id: "market.concentration", severity: "medium", points: 10, title: `Top holder owns ${(top * 100).toFixed(0)}% of supply`, detail: "Highly concentrated supply.", evidence: { topShare: top } });
      }
    } catch { /* optional */ }
  }

  // Order book depth vs XLM.
  let bidDepth = 0;
  try {
    // Offers selling XLM for our asset = bids for it.
    const bids = (await horizon.get("/order_book", { ...assetParams("selling", "native"), ...assetParams("buying", asset), limit: 20 })).asks ?? [];
    bidDepth = bids.length;
  } catch { /* handled below through path check */ }

  // Exit simulation: can you actually sell 100 units into XLM?
  let exit: { ok: boolean; out?: number } = { ok: false };
  try {
    const p = await horizon.get("/paths/strict-send", { ...assetParams("source", asset), source_amount: TEST_AMOUNT, destination_assets: "native" });
    const best = (p._embedded?.records ?? []).map((r: any) => Number(r.destination_amount)).sort((a: number, b: number) => b - a)[0];
    exit = best ? { ok: true, out: best } : { ok: false };
  } catch { exit = { ok: false }; }

  if (!exit.ok) {
    out.push({
      id: "market.no_exit", severity: "high", points: 30,
      title: `Cannot sell ${TEST_AMOUNT} ${asset.code} for XLM`,
      detail: "Horizon finds no payment path (order book or AMM) from this asset to XLM. Holders are likely unable to cash out.",
      evidence: { testAmount: TEST_AMOUNT, orderBookBids: bidDepth, liquidityPools: pools },
    });
  } else {
    out.push({
      id: "market.exit", severity: "positive", points: -8,
      title: `Can sell ${TEST_AMOUNT} ${asset.code} for ~${exit.out!.toFixed(2)} XLM`,
      detail: "A real payment path to XLM exists through the order book and/or AMM pools.",
      evidence: { testAmount: TEST_AMOUNT, xlmOut: exit.out, liquidityPools: pools },
    });
  }

  // Trading pattern: recent trade count vs distinct counterparties (wash-trading smell).
  try {
    const tr = (await horizon.get("/trades", { ...assetParams("base", asset), ...assetParams("counter", "native"), order: "desc", limit: 200 }))._embedded?.records ?? [];
    const recent = tr.filter((t: any) => now().getTime() - new Date(t.ledger_close_time).getTime() < 30 * 86_400_000);
    if (recent.length >= 20) {
      const parties = new Set<string>();
      for (const t of recent) { if (t.base_account) parties.add(t.base_account); if (t.counter_account) parties.add(t.counter_account); }
      if (parties.size > 0 && parties.size <= 4) {
        out.push({ id: "market.wash", severity: "high", points: 20, title: `${recent.length} recent trades among only ${parties.size} accounts`, detail: "Almost all volume is between a few wallets: classic wash trading to fake activity.", evidence: { trades: recent.length, accounts: parties.size } });
      }
    } else if (recent.length === 0 && exit.ok && holders < 1000) {
      out.push({ id: "market.dead", severity: "low", points: 5, title: "No XLM trades in the last 30 days", detail: "Quiet market; price discovery is unreliable." });
    }
  } catch { /* optional */ }

  return out;
}
