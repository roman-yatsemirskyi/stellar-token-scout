# Stellar Token Scout

**A scam-asset checker for Stellar, with a pay-per-call API that AI agents can use.**

Anyone can issue a token called `USDC` on Stellar. Token Scout takes a `CODE:ISSUER` pair and answers: *is this the real thing, a look-alike, or a rug-pull setup?* It reads the ledger through Horizon, verifies the issuer's `stellar.toml` (SEP-1), simulates selling the asset for XLM, and returns a 0-100 score with plain-English reasons.

Built for **Stellar Hacks: Full Orbit**.

**Live demo:** <https://stellar-token-scout.onrender.com> (web UI, free check, and the paid x402 agent endpoint on testnet: `GET /api/v1/check`). It runs on a free instance, so the first request after a quiet period can take up to about a minute while it wakes up.

![Fake USDC flagged as a scam](docs/screenshots/fake-usdc.png)

## Quick start

```bash
git clone https://github.com/roman-yatsemirskyi/stellar-token-scout && cd stellar-token-scout && npm install && npm run check -- USDC GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC
```

That prints the report for a real counterfeit USDC found on mainnet (score 0, likely scam). Requires Node.js 20+; no keys, no account, read-only. Both `CODE:ISSUER` and `CODE ISSUER` work.

Want the web UI instead? `npm run serve` and open <http://localhost:8787> (works with no configuration; the paid agent endpoint is simply switched off until you set `PAY_TO`).

## Submission

| | |
|---|---|
| Hackathon | Stellar Hacks: Full Orbit (DoraHacks) |
| Repository | <https://github.com/roman-yatsemirskyi/stellar-token-scout> (public, MIT) |
| Testnet payment proof | [`a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498`](https://stellar.expert/explorer/testnet/tx/a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498) (ledger 6251876) |
| Re-run after the payer-binding hardening | [`4c2243118909dc5ab283b8b2a63556233dadbd2c34610ca3d61e137f640b2858`](https://stellar.expert/explorer/testnet/tx/4c2243118909dc5ab283b8b2a63556233dadbd2c34610ca3d61e137f640b2858) |
| Demo video | _to be added (placeholder: link goes here before submission)_ |
| Live demo | _not hosted yet; run locally with `npm run serve`_ |
| Soroban contract | none (see below) |

## What is real, what is mocked, what does not exist

**Real (verified against live networks):** all Horizon reads (mainnet), `stellar.toml` fetching, the exit simulation, the scoring, the 402 payment flow settled by an actual Stellar **testnet** payment that the server verifies on Horizon, and the Ed25519 attestations.

**Mocked only in the offline unit tests:** Horizon responses and `stellar.toml` (`npm test`, 139 tests, deterministic). The live suite (`npm run test:live`, 5 tests) hits real mainnet.

**Not built / honest gaps:**
- The Soroban attestation registry is deployed on **testnet only** (see below); it is not on mainnet, and recording from the server is opt-in (`REGISTRY_CONTRACT_ID`) and untested against a live paid request (the unit/integration tests mock the recorder; the real on-chain record was made by `scripts/record-demo.ts`).
- Payments are settled on **testnet** in the demo; mainnet is one env var (`PAYMENT_NETWORK=public`) but has not been exercised.
- It is x402-*style*, not a facilitator-compatible x402 implementation (we verify the Stellar payment directly on Horizon).
- No hosted demo, no MCP wrapper or npm package yet.
- The registry of known assets is a curated list of 25 entries (not a live directory); anything not on it is judged by on-chain and `stellar.toml` signals only.
- Scoring is heuristic. Example: a token with a working but near-worthless sell path still earns the "can sell" bonus; the score is a triage aid, not a guarantee.

## What it checks

| Area | Signal | Effect |
|---|---|---|
| Impersonation | Same code as one of 25 registered assets (USDC, EURC, AQUA, yUSDC/yXLM/yBTC/yETH, BTC/ETH anchors, PYUSD, USDY, SHX, CETES/USTRY, MTL/EURMTL, ...) from a different issuer from a different issuer; case/homoglyph look-alikes (`USDc`, `U5DC`); a credit asset named `XLM`; vanity issuer address spelling the code | critical / high |
| Issuer flags | `AUTH_CLAWBACK_ENABLED`, `AUTH_REVOCABLE`, `AUTH_REQUIRED`; issuer missing from ledger | high / medium |
| Issuer history | Account age (new = risky, 1y+ = bonus); locked issuer (no active signers) vs single-key control | +/- |
| SEP-1 `stellar.toml` | No `home_domain`; toml unreachable; toml lists a *different* issuer for the code; toml does not mention the asset; toml confirms exact code+issuer | high to positive |
| Liquidity | **Exit simulation**: Horizon `strict-send` path for 100 units to XLM (order book + AMM). No path = holders cannot cash out | high |
| Adoption | Holder count tiers; unsolicited-airdrop signature (claimable balances > holders) | +/- |
| Failure handling | A network error / HTTP 429 during a check is retried with backoff and, if it still fails, reported as "could not verify". It is never turned into a scam signal and never counted as clean | n/a |
| Distribution | Top-holder share (exact for assets with up to 200 holders) | high / medium |
| Trading pattern | Many recent trades among very few accounts (wash trading) | high |

Scoring starts at 100, subtracts per finding, adds bonuses for verified signals. Any `critical` finding caps the score at 10. A check that cannot run (network error, unreachable official domain) is listed under **Could not verify** and is never counted as clean.

## Real-asset results (Stellar mainnet, read-only)

Reproduce with `npm run test:live`. Full output is in [`docs/samples/`](docs/samples).

| Asset | Score | Verdict | Why |
|---|---|---|---|
| `LIBRO` by `GBVYKI...YHSD` (small real token, [sample](docs/samples/caution-libro.txt)) | 66 | **caution** | 6 holders, top holder owns 62%, toml unreadable, single-key issuer; but it can be sold |
| `USDC` by Circle `GA5ZSE...4KZVN` | 100 | likely legit | official issuer, 2.6M holders, 100 USDC sells for ~835 XLM, 1y+ old |
| `USDC` by `GDXCM4...EUSDC` (real scam found on mainnet) | 0 | likely scam | impersonates Circle USDC, no exit path, vanity address, 60% held by one wallet |
| `USDC` by `GDVUDC...2CUSDC` (second real fake, 1,200+ trustlines) | 0 | likely scam | impersonation; issuer account no longer exists on the ledger |
| `GOLD` by `GDYJT6...OSSOL` | 4 | likely scam | clawback + freeze flags, no exit path, 86% held by one wallet |
| `AQUA`, `yXLM` (real, registered) | 100 | likely legit | toml lists the exact asset, deep liquidity |

## How to run

Requires Node.js 20+.

```bash
npm install

# 1. CLI (queries mainnet Horizon, read-only, no keys)
npm run check -- USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
npm run check -- USDC GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC --json
# exit codes: 0 legit, 1 caution, 3 high-risk/scam, 2 usage error (with a specific message)

# 2. Tests
npm test            # 133 offline tests (mocked Horizon, in-process HTTP server)
npm run test:live   # 5 tests against real mainnet assets

# 3. Web UI + free API: no configuration needed
npm run serve       # http://localhost:8787

# 4. Paid agent endpoint + testnet demo
npm run keys        # creates a throwaway TESTNET merchant/agent/attestation keypair (friendbot funded, git-ignored)
PAY_TO=G... npm run serve     # PAY_TO = merchant public key printed above; see .env.example
npm run demo:pay -- USDC:GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC
```

## Paid endpoint for agents (x402-style, on Stellar)

`GET /api/v1/check?asset=CODE:ISSUER&payer=G...` (disabled with HTTP 503 and a clear message unless `PAY_TO` is set)

1. Without payment the server answers **HTTP 402** with payment requirements: price in XLM, `payTo`, and a 32-byte hash **memo** challenge. The challenge is `HMAC(secret, asset | payer | nonce | expiresAt)`: it is bound to the paying account (`payer`, which must be the transaction's source account) and to a random `nonce` that is only ever sent to that client and is never on-chain.
2. The agent sends a normal Stellar payment with that memo.
3. The agent retries with `X-PAYMENT: base64({"txHash": "...", "expiresAt": ..., "nonce": "..."})`.
4. The server verifies the transaction on Horizon (successful, native payment of at least the price to `payTo` from the payer, memo equals the challenge) and returns the full report plus an **Ed25519 attestation** signed with a Stellar key, so the result can be verified and cached by third parties.

Replay protection is atomic: the transaction hash is reserved in memory *before* the Horizon lookup and released only if verification fails, so parallel requests with one hash cannot both be served. Spent hashes persist in `data/used-payments.json` (the directory is created at startup; if it cannot be written, the server logs a loud warning and runs memory-only).

This follows the shape of the x402 protocol (402 + payment header + settlement response) but settles with a native Stellar payment verified directly on Horizon rather than through an x402 facilitator. It is not a facilitator-compatible x402 implementation; we say so rather than overclaim.

`GET /api/free/check?asset=...` returns the same findings without payment (rate limited, no attestation); the web UI uses it.

### On-chain proof (Stellar testnet)

| What | Value |
|---|---|
| Agent paid for a report (tx) | [`a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498`](https://stellar.expert/explorer/testnet/tx/a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498) (ledger 6251876, successful, hash memo) |
| Merchant (testnet) | `GBS7JWXTWDO7ABX2C6V7VIJCHPXL527AO7F7ETSX3GWOSCKCAWHQDOMJ` |
| Attestation signer | `GBWJO4YPXNEP5W45TILH2DW3BRXAQPG2JOC2F2B7K2EJRZ2JFFYGHNG2` |

The demo run printed: report served, attestation signature valid, and a replay of the same payment rejected with HTTP 402.

### Soroban attestation registry (Stellar testnet)

`contracts/attestation-registry` (Rust, soroban-sdk 23) stores `Attestation { report_hash, asset_code, issuer, score, verdict, attester, ledger, timestamp }` keyed by the SHA-256 of a report. `record(...)` requires the attester's auth, rejects scores over 100 and refuses to overwrite an existing hash (first attester wins, nobody can rewrite it); `get(report_hash)` reads it back; each record emits an `attest` event. `cargo test` runs 7 contract tests.

| What | Value |
|---|---|
| Contract ID (testnet) | [`CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON`](https://stellar.expert/explorer/testnet/contract/CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON) |
| Deploy tx | [`3fd7d3412505d9b19098b8d00c1d4dae71c8edf499a77b0fd8b805e58e9350cf`](https://stellar.expert/explorer/testnet/tx/3fd7d3412505d9b19098b8d00c1d4dae71c8edf499a77b0fd8b805e58e9350cf) |
| Attestation tx (USDC report, score 100) | [`a87dfdf744cff751ea230448964c37ed95b51605b248b0d111e6550089d4b172`](https://stellar.expert/explorer/testnet/tx/a87dfdf744cff751ea230448964c37ed95b51605b248b0d111e6550089d4b172) |
| Report SHA-256 | `3ffdb2581da9a0de433f2391cdb7c20e110df0d49e9447c9f4c4650ff28fe7a9` |

`get` on that hash returned the stored record, and a second `record` for the same hash failed with contract error #1 (AlreadyRecorded). Enable it on the server with `REGISTRY_CONTRACT_ID=C...` (paid reports are then also recorded on-chain, fire-and-forget; failures never affect the response). Build: `stellar contract build`; record a demo attestation: `npx tsx scripts/record-demo.ts`.

## Design notes

- TypeScript on Node, Horizon over plain `fetch`, `@stellar/stellar-sdk` for keys, signing and the payment client. `smol-toml` parses `stellar.toml`.
- SSRF guard for the issuer-controlled `home_domain`: it must be a plain DNS name (numeric, hex and short IP spellings such as `127.1` or `0x7f.0.0.1` are rejected); the name is **resolved first** and refused if any address is private, loopback, link-local, CGNAT, multicast or reserved (IPv4 and IPv6, including IPv4-mapped forms); the connection is then **pinned to the validated addresses** (no second lookup, so no DNS rebinding); redirects are not followed; the body is read as a stream and aborted at 256 KiB.
- The registry of official issuers is verified live: `test/live.test.ts` fails if an issuer's `home_domain` stops matching.
- Known limits: scoring is a heuristic, not a guarantee. The registry is a curated static list (25 assets whose issuers' on-chain home_domain was checked against Horizon), not a live directory. Codes shared by several legitimate issuers (EURC, BTC, ETH) are flagged "high" rather than "critical" when used by an unlisted issuer. Holder concentration is exact only for assets with up to 200 holders because Horizon cannot sort holders by balance. `circle.com` blocks some regions, so Circle's toml can be unreachable; the report then says "could not verify" and relies on the registry.

## How it compares

| | Stellar Expert asset directory | Blockaid | Webacy | **Token Scout** |
|---|---|---|---|---|
| Verdict for an arbitrary `CODE:ISSUER` | Community ratings and a malicious-asset flag | Token / address risk scanning API | Risk APIs incl. malicious-issuer-token detection | Score 0-100, grade, plain-English findings |
| Sells-for-XLM exit simulation (can holders actually cash out?) | No | Not documented for Stellar | Not documented | **Yes** (Horizon strict-send path for 100 units) |
| Impersonation (same code, wrong issuer; homoglyphs; fake XLM) | Partly (directory) | Heuristics | Heuristics | **Yes**, against a verified issuer registry |
| Pay-per-call for **agents** with no account or API key | No | API key / contract | API key / contract | **Yes**: x402-style 402 + native Stellar payment, no signup |
| Result a third party can verify offline | No | No | No | **Yes**: Ed25519 attestation over the report hash |
| Open source, self-hostable, free tier | Partly | No | No | **Yes** (MIT) |

Caveats: this table reflects our reading of the vendors' public descriptions on 2026-12-15 and may be out of date; Blockaid and Webacy have broader multi-chain coverage and far larger data sets than a hackathon project. Our edge is narrow and specific: Stellar-native checks (clawback/revocable flags, SEP-1, path-payment exit simulation) delivered through a machine payment rail with signed output.

## Who it is for and why that price

**Target customers**
1. **Wallets and DEX front-ends** that list user-added assets and want a warning before a user trusts a counterfeit `USDC`.
2. **DEX aggregators and routers** that need an automated "is this pool/token safe to route through" gate.
3. **Trading and payment agents** (LLM or rule based) that discover assets on their own and must decide in seconds, without a human, an API key or a billing relationship.

**Pricing.** Default `PRICE_XLM=1`, roughly US$0.12 at the 2026-12-15 XLM price, configurable. The reasoning: an agent that skips the check risks the whole position (hundreds of dollars is a typical small trade), a call costs us a few Horizon requests and a toml fetch (fractions of a cent), and a flat per-call micro-price needs no account, invoice or minimum. Wallets and aggregators with volume would want a subscription or a batch price; that is not built, and the price has not been validated with real customers.

## AI disclosure

This project was designed and written with the help of an AI coding assistant (Claude, by Anthropic), directed and reviewed by the team. All code was written during the hackathon window; see the git history. Tests were run against live Stellar mainnet and testnet, and the transaction above was produced by the demo script.

## License

MIT
