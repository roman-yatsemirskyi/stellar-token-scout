import { assetParams } from "../horizon.js";
import type { Context, Finding } from "../types.js";

const TEST_AMOUNT = 100; // units of the asset used for the exit simulation
const RECEIVE_XLM = 10; // for cheap tokens: can the market pay out this much XLM at all?
const DUST_XLM = 1; // an exit worth less than this (for TEST_AMOUNT units) is not real liquidity
const MIN_XLM_PER_DOLLAR = 1; // conservative: XLM has never traded above $1, so a real $1 token is worth more than 1 XLM
const STABLE_LIKE = /^(?:[A-Z]{0,3}(?:USD|EUR|GBP)[A-Z]?|USD[CT]|EURC)$/i;

/** Adoption, liquidity, exit simulation and trading-pattern checks. */
interface AssetRecord { accounts?: { authorized?: number }; num_liquidity_pools?: number; num_claimable_balances?: number }
interface Balance { asset_code?: string; asset_issuer?: string; balance: string }
interface PathRecord { destination_amount: string }
interface TradeRecord { ledger_close_time: string; base_account?: string; counter_account?: string }
type Page<T> = { _embedded?: { records?: T[] } };

export async function checkMarket(ctx: Context): Promise<{ findings: Finding[]; unverified?: string }> {
  const { asset, horizon, now } = ctx;
  const out: Finding[] = [];
  const unverified: string[] = [];
  const result = () => ({ findings: out, ...(unverified.length ? { unverified: unverified.join("; ") } : {}) });
  const rec = (await horizon.get<Page<AssetRecord>>("/assets", { asset_code: asset.code, asset_issuer: asset.issuer, limit: 1 }))._embedded?.records?.[0];

  if (!rec) {
    out.push({
      id: "market.no_holders", severity: "high", points: 25,
      title: "Nobody holds this asset",
      detail: "Horizon has no record of a trustline for this code + issuer pair.",
    });
    return result();
  }
  const holders = rec.accounts?.authorized ?? 0;
  const pools = rec.num_liquidity_pools ?? 0;
  const claimable = rec.num_claimable_balances ?? 0;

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
      const accts = (await horizon.get<Page<{ balances: Balance[] }>>("/accounts", { asset: `${asset.code}:${asset.issuer}`, limit: 200 }))._embedded?.records ?? [];
      const bal = accts.map((a) => Number(a.balances.find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer)?.balance ?? 0)).sort((a, b) => b - a);
      const total = bal.reduce((s: number, x: number) => s + x, 0);
      if (total > 0 && bal.length >= 2) {
        const top = bal[0] / total;
        if (top >= 0.9) out.push({ id: "market.concentration", severity: "high", points: 20, title: `One wallet holds ${(top * 100).toFixed(0)}% of supply`, detail: "A single holder can dump the whole float.", evidence: { topShare: top } });
        else if (top >= 0.6) out.push({ id: "market.concentration", severity: "medium", points: 10, title: `Top holder owns ${(top * 100).toFixed(0)}% of supply`, detail: "Highly concentrated supply.", evidence: { topShare: top } });
      }
    } catch (e) { unverified.push(`holder concentration not checked (${errMsg(e)})`); }
  }

  // Order book depth vs XLM.
  let bidDepth = 0;
  try {
    // Offers selling XLM for our asset = bids for it.
    const bids = (await horizon.get("/order_book", { ...assetParams("selling", "native"), ...assetParams("buying", asset), limit: 20 })).asks ?? [];
    bidDepth = bids.length;
  } catch { /* handled below through path check */ }

  // Exit simulation: can you actually sell 100 units into XLM?
  // Three outcomes: a path exists, Horizon answered and there is none, or we could not find out
  // (network error, 429, 5xx after retries). Only the second may count against the asset.
  let exit: { state: "ok"; out: number } | { state: "none" } | { state: "unknown" } = { state: "unknown" };
  try {
    const p = await horizon.get<Page<PathRecord>>("/paths/strict-send", { ...assetParams("source", asset), source_amount: TEST_AMOUNT, destination_assets: "native" });
    const best = (p._embedded?.records ?? []).map((r) => Number(r.destination_amount)).sort((a, b) => b - a)[0];
    exit = best ? { state: "ok", out: best } : { state: "none" };
  } catch (e) {
    unverified.push(`exit simulation could not run (${errMsg(e)}); not counted as "no exit"`);
  }

  // Only for a non-stablecoin whose 100 units are worth under DUST_XLM: is it cheap-but-liquid or dust?
  const probe = exit.state === "ok" && exit.out < DUST_XLM && !STABLE_LIKE.test(asset.code) ? await cheapButLiquid(ctx, unverified) : null;

  if (exit.state === "none") {
    out.push({
      id: "market.no_exit", severity: "high", points: 30,
      title: `Cannot sell ${TEST_AMOUNT} ${asset.code} for XLM`,
      detail: "Horizon finds no payment path (order book or AMM) from this asset to XLM. Holders are likely unable to cash out.",
      evidence: { testAmount: TEST_AMOUNT, orderBookBids: bidDepth, liquidityPools: pools },
    });
  } else if (exit.state === "ok" && STABLE_LIKE.test(asset.code) && exit.out < TEST_AMOUNT * MIN_XLM_PER_DOLLAR) {
    // A real $1 stablecoin sells for several XLM per unit; under 1 XLM per unit it is not worth a dollar at any recent XLM price.
    out.push({
      id: "market.depeg", severity: "high", points: 45,
      title: `Named like a dollar/euro stablecoin, but ${TEST_AMOUNT} ${asset.code} sell for only ~${exit.out.toFixed(2)} XLM`,
      detail: `A genuine fiat-backed stablecoin is worth about one unit of its currency, which is more than ${MIN_XLM_PER_DOLLAR} XLM per token. This one trades far below that, so the name does not match its value.`,
      evidence: { testAmount: TEST_AMOUNT, xlmOut: exit.out, minExpected: TEST_AMOUNT * MIN_XLM_PER_DOLLAR },
    });
  } else if (exit.state === "ok" && exit.out < DUST_XLM && probe !== true) {
    if (probe === false) out.push({
      id: "market.exit_dust", severity: "medium", points: 10,
      title: `Selling ${TEST_AMOUNT} ${asset.code} returns only ~${exit.out.toFixed(4)} XLM`,
      detail: `A payment path exists, but ${TEST_AMOUNT} units pay almost nothing and no path can deliver even ${RECEIVE_XLM} XLM for this asset, so there is no meaningful liquidity to exit into.`,
      evidence: { testAmount: TEST_AMOUNT, xlmOut: exit.out, liquidityPools: pools },
    });
  } else if (exit.state === "ok") {
    out.push({
      id: "market.exit", severity: "positive", points: -8,
      title: exit.out < DUST_XLM
        ? `Low unit price, but the market can pay out ${RECEIVE_XLM} XLM (${TEST_AMOUNT} ${asset.code} sell for ~${exit.out.toFixed(4)} XLM)`
        : `Can sell ${TEST_AMOUNT} ${asset.code} for ~${exit.out.toFixed(2)} XLM`,
      detail: "A real payment path to XLM exists through the order book and/or AMM pools.",
      evidence: { testAmount: TEST_AMOUNT, xlmOut: exit.out, liquidityPools: pools },
    });
  }

  // Trading pattern: recent trade count vs distinct counterparties (wash-trading smell).
  try {
    const tr = (await horizon.get<Page<TradeRecord>>("/trades", { ...assetParams("base", asset), ...assetParams("counter", "native"), order: "desc", limit: 200 }))._embedded?.records ?? [];
    const recent = tr.filter((t) => now().getTime() - new Date(t.ledger_close_time).getTime() < 30 * 86_400_000);
    if (recent.length >= 20) {
      const parties = new Set<string>();
      for (const t of recent) { if (t.base_account) parties.add(t.base_account); if (t.counter_account) parties.add(t.counter_account); }
      if (parties.size > 0 && parties.size <= 4) {
        out.push({ id: "market.wash", severity: "high", points: 20, title: `${recent.length} recent trades among only ${parties.size} accounts`, detail: "Almost all volume is between a few wallets: classic wash trading to fake activity.", evidence: { trades: recent.length, accounts: parties.size } });
      }
    } else if (recent.length === 0 && exit.state === "ok" && holders < 1000) {
      out.push({ id: "market.dead", severity: "low", points: 5, title: "No XLM trades in the last 30 days", detail: "Quiet market; price discovery is unreliable." });
    }
  } catch (e) { unverified.push(`trading pattern not checked (${errMsg(e)})`); }

  return result();
}

/**
 * 100 units of a cheap token (e.g. AQUA) can be worth under 1 XLM while the market is deep. Ask the other way round:
 * is there a path that delivers RECEIVE_XLM XLM for this asset at all? true = liquid, false = dust, null = unknown.
 */
async function cheapButLiquid({ asset, horizon }: Context, unverified: string[]): Promise<boolean | null> {
  try {
    const p = await horizon.get<Page<{ source_amount: string }>>("/paths/strict-receive", {
      source_assets: `${asset.code}:${asset.issuer}`, ...assetParams("destination", "native"), destination_amount: RECEIVE_XLM,
    });
    return (p._embedded?.records ?? []).length > 0;
  } catch (e) {
    unverified.push(`second liquidity probe could not run (${errMsg(e)})`);
    return null;
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
