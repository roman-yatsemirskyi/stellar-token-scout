# Stellar Token Scout

**A scam-asset checker for Stellar that AI agents can call, pay for over standard x402, and use to vet a transaction before signing it.**

Anyone can issue a token called `USDC` on Stellar. Token Scout takes a `CODE:ISSUER` pair and answers: *is this the real thing, a look-alike, or a rug-pull setup?* It reads the ledger through Horizon, checks the issuer against the Stellar Expert directory of reported scams, verifies the issuer's `stellar.toml` (SEP-1), simulates selling the asset for XLM, and returns a 0-100 score with plain-English reasons.

Built for **Stellar Hacks: Full Orbit**.

**Live demo:** <https://stellar-token-scout.onrender.com> (web UI, free check, pre-sign transaction guard, and the paid standard x402 endpoint on testnet: `GET /api/x402/check`). It runs on a free instance, so the first request after a quiet period can take up to about a minute while it wakes up.

![Fake USDC flagged as a scam](docs/screenshots/fake-usdc.png)

## Quick start

```bash
git clone https://github.com/roman-yatsemirskyi/stellar-token-scout && cd stellar-token-scout && npm install && npm run check -- USDC GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC
```

That prints the report for a real counterfeit USDC found on mainnet (score 0, likely scam). Requires Node.js 20+; no keys, no account, read-only. Both `CODE:ISSUER` and `CODE ISSUER` work.

**Use it from an AI agent (MCP).** In Claude Code:

```bash
claude mcp add stellar-token-scout -- npx tsx /path/to/stellar-token-scout/src/mcp.ts
```

Tools: `check_stellar_asset` (free report), `guard_stellar_transaction` (sign / review / warn / block for a transaction envelope), `buy_signed_report` (pays the hosted service over x402 with a testnet key in `AGENT_SECRET`, capped at 2 XLM per call). A real Claude Code run is in [`docs/samples/claude-code-agent-run.md`](docs/samples/claude-code-agent-run.md): the agent refused a fake "airdrop claim" that would have added an attacker as signer, then paid over x402 and returned the signed report with its settlement transaction.

Want the web UI instead? `npm run serve` and open <http://localhost:8787> (works with no configuration; the paid agent endpoint is simply switched off until you set `PAY_TO`).

## Submission

| | |
|---|---|
| Hackathon | Stellar Hacks: Full Orbit (DoraHacks) |
| Repository | <https://github.com/roman-yatsemirskyi/stellar-token-scout> (public, MIT) |
| Testnet payment proof | [`a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498`](https://stellar.expert/explorer/testnet/tx/a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498) (ledger 6251876) |
| Standard x402 payment (exact scheme, `@x402/stellar`) against the live demo, 2026-12-21 | [`2fd3b1531148ad99ebfe1730e15dd54bda77ab26b34821fb36bc294088cef99a`](https://stellar.expert/explorer/testnet/tx/2fd3b1531148ad99ebfe1730e15dd54bda77ab26b34821fb36bc294088cef99a) |
| Claude Code agent paying through the MCP tool, 2026-12-21 | [`b4562148eefdfac39bf8923a65a2e21ccdd41588470bbfb8a79d6284272b5692`](https://stellar.expert/explorer/testnet/tx/b4562148eefdfac39bf8923a65a2e21ccdd41588470bbfb8a79d6284272b5692) |
| Legacy memo-payment route against the live demo (2026-12-20) | [`26cf9d0de0e9403f11a8457608c46d54a259712f9f00968a4facd75c512cf04e`](https://stellar.expert/explorer/testnet/tx/26cf9d0de0e9403f11a8457608c46d54a259712f9f00968a4facd75c512cf04e); the server then recorded the report on Soroban: [`2b7e08e38ae22c22dc39b65fce17594ab79453326882aa68eb9b8f73087f0d1b`](https://stellar.expert/explorer/testnet/tx/2b7e08e38ae22c22dc39b65fce17594ab79453326882aa68eb9b8f73087f0d1b) |
| Re-run after the payer-binding hardening | [`4c2243118909dc5ab283b8b2a63556233dadbd2c34610ca3d61e137f640b2858`](https://stellar.expert/explorer/testnet/tx/4c2243118909dc5ab283b8b2a63556233dadbd2c34610ca3d61e137f640b2858) |
| Demo video | _link added with the submission_ |
| Live demo | <https://stellar-token-scout.onrender.com> (free instance; the first request after idling can take about a minute) |
| Soroban contract (testnet) | [`CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON`](https://stellar.expert/explorer/testnet/contract/CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON) (see below) |

## What is real, what is mocked, what does not exist

**Real (verified against live networks):** all Horizon reads (mainnet), the Stellar Expert directory lookup, `stellar.toml` fetching, the exit simulation, the scoring, the standard x402 flow settled on Stellar **testnet** through Soroban, the legacy memo-payment flow, the MCP server driven by a real Claude Code session, and the Ed25519 attestations.

**Mocked only in the offline unit tests:** Horizon responses and `stellar.toml` (`npm test`, 166 tests, deterministic; the MCP test starts the real server over stdio). The live suite (`npm run test:live`, 5 tests) hits real mainnet.

**Not built / honest gaps:**
- The Soroban attestation registry is deployed on **testnet only** (see below), not on mainnet. The live demo records every paid report there; the contract does not judge who is a trustworthy attester, so a verifier must check that the stored `attester` is the published key (see "Trust model").
- Payments are settled on **testnet** in the demo; mainnet is one env var (`PAYMENT_NETWORK=public`) but has not been exercised.
- The x402 route uses the official `@x402/stellar` exact scheme with a **built-in facilitator** (our own key submits the transfer and pays the fee). Pointing it at a hosted facilitator is a constructor option but has not been exercised. The price is charged in native XLM through its Stellar Asset Contract, not USDC, so a testnet agent needs no trustline or faucet.
- Not published to npm yet; the MCP server runs from a clone.
- The registry of official issuers is a curated list of 25 entries. Beyond it the scout relies on the Stellar Expert directory (community-reported scam tags and named issuers) plus on-chain and `stellar.toml` signals; the directory is only consulted for mainnet assets.
- Scoring is heuristic: a triage aid, not a guarantee. A brand-new scam that nobody has reported yet and that copies a healthy-looking market can still score well; that is why the report lists every reason instead of only a number.

## What it checks

| Area | Signal | Effect |
|---|---|---|
| Scam reports | Issuer tagged `malicious` / `unsafe` in the [Stellar Expert directory](https://stellar.expert/directory) | critical |
| Identified issuer | Issuer named in the directory with no scam tag: a positive signal, and a second legitimate issuer of a famous code (XRP by Firefly) or a regulated issuer's compliance flags (MoneyGram MGUSD) are not called counterfeit | positive / softened |
| Impersonation | Same code as one of 25 registered assets (USDC, EURC, AQUA, yUSDC/yXLM/yBTC/yETH, BTC/ETH anchors, PYUSD, USDY, SHX, CETES/USTRY, MTL/EURMTL, ...) from a different issuer; case/homoglyph look-alikes (`USDc`, `U5DC`); a credit asset named `XLM`; vanity issuer address spelling the code | critical / high |
| Issuer flags | `AUTH_CLAWBACK_ENABLED`, `AUTH_REVOCABLE`, `AUTH_REQUIRED`; issuer missing from ledger | high / medium |
| Issuer history | Account age (new = risky, 1y+ = bonus); locked issuer (no active signers) vs single-key control | +/- |
| SEP-1 `stellar.toml` | No `home_domain`; toml unreachable; toml lists a *different* issuer for the code; toml does not mention the asset; toml confirms exact code+issuer | high to positive |
| Liquidity | **Exit simulation**: Horizon `strict-send` path for 100 units to XLM (order book + AMM). No path = holders cannot cash out. A path that pays almost nothing earns no bonus unless a second probe (`strict-receive` 10 XLM) proves the token is just cheap, not illiquid | high / medium / bonus |
| Price sanity | A code that looks like a fiat stablecoin (`*USD*`, `*EUR*`, `*GBP*`) but sells for under 1 XLM per unit cannot be worth a dollar | high |
| Thin market | Under 100 holders the score is capped at 69 (never "likely legit") unless the issuer is official | cap |
| Adoption | Holder count tiers; unsolicited-airdrop signature (claimable balances > holders) | +/- |
| Failure handling | A network error / HTTP 429 during a check is retried with backoff and, if it still fails, reported as "could not verify". It is never turned into a scam signal and never counted as clean | n/a |
| Distribution | Top-holder share (exact for assets with up to 200 holders) | high / medium |
| Trading pattern | Many recent trades among very few accounts (wash trading) | high |

Scoring starts at 100, subtracts per finding, adds bonuses for verified signals. Any `critical` finding caps the score at 10. A check that cannot run (network error, unreachable official domain) is listed under **Could not verify** and is never counted as clean.

## Real-asset results (Stellar mainnet, read-only)

Reproduce with `npm run test:live`. Full output is in [`docs/samples/`](docs/samples).

Run on 2026-12-20 against mainnet:

| Asset | Score | Verdict | Why |
|---|---|---|---|
| `USDC` by Circle `GA5ZSE...4KZVN` | 100 | likely legit | official issuer, 2.6M holders, 100 USDC sells for ~856 XLM, 1y+ old |
| `AQUA`, `yXLM` (real, registered) | 100 | likely legit | toml lists the exact asset, deep liquidity (AQUA is cheap per unit, the second liquidity probe confirms the market) |
| `XRP` by Firefly `GBXRPL...DTD5` | 100 | likely legit | not our registered XRP issuer, but the directory names it Firefly (fchain.io); 57k holders, 100 XRP sell for ~666 XLM. The same-code note stays in the report |
| `MGUSD` by MoneyGram `GAIUGZ...JSUZ` | 69 | caution | permissioned regulated stablecoin (clawback, freeze, approval are not penalized for an identified issuer); only 26 holders, so capped |
| `LIBRO` by `GBVYKI...YHSD` (small real token, [sample](docs/samples/caution-libro.txt)) | 66 | caution | 6 holders, top holder owns 62%, toml unreadable; cheap but can be sold |
| `RLUSD` by `GB4HDF...HO6Q` (unofficial) | 40 | high risk | named like a dollar stablecoin but 100 sell for ~0.00 XLM; 30 holders, 62% in one wallet |
| `USDC` by `GDXCM4...EUSDC` (real scam found on mainnet) | 0 | likely scam | impersonates Circle USDC, no exit path, vanity address, 60% held by one wallet |
| `USDC` by `GDVUDC...2CUSDC` (second real fake, 1,200+ trustlines) | 0 | likely scam | flagged malicious in the directory, impersonation, issuer account deleted, worth ~0 XLM |
| `GOLD` by `GDYJT6...OSSOL` | 0 | likely scam | flagged malicious, clawback + freeze flags, no exit path, 86% held by one wallet |
| `eDESCRIPT` by `GA23SB...OTFJ` | 10 | likely scam | flagged malicious / unsafe in the directory ("exlm-SCAM"); before the directory check it scored 100, which is why the check exists |

## How to run

Requires Node.js 20+.

```bash
npm install

# 1. CLI (queries mainnet Horizon, read-only, no keys)
npm run check -- USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
npm run check -- USDC GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC --json
# exit codes: 0 legit, 1 caution, 3 high-risk/scam, 2 usage error (with a specific message)

# 2. Tests
npm test            # 166 offline tests (mocked Horizon, in-process HTTP server)
npm run test:live   # 5 tests against real mainnet assets

# 3. Web UI + free API: no configuration needed
npm run serve       # http://localhost:8787

# 4. Paid agent endpoint + testnet demo
npm run keys        # creates a throwaway TESTNET merchant/agent/attestation keypair (friendbot funded, git-ignored)
PAY_TO=G... npm run serve     # PAY_TO = merchant public key printed above; see .env.example
npm run demo:x402 -- USDC:GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC   # standard x402
npm run demo:pay -- USDC:GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC    # legacy memo route

# 5. MCP server for agents (stdio)
npm run mcp
```

## Pre-sign guard: check a transaction before you sign it

`POST /api/free/guard` with `{"xdr": "<base64 transaction envelope>"}` (also the MCP tool `guard_stellar_transaction`).

Most Stellar wallet thefts are not fake tokens alone: a phishing "airdrop claim" asks the user to sign a transaction that quietly adds the attacker as a signer, or merges the account away. The guard reads the envelope before it is signed, scouts every non-native asset in it (trustlines, payments, path payments and their hops, offers, claimable balances), flags account-takeover operations (new signer, master key weight 0, account merge), and answers `allow`, `review`, `warn` or `block` with the reasons. An asset that cannot be checked makes the answer `review`, never `allow`.

## Paid endpoint for agents: standard x402 on Stellar

`GET /api/x402/check?asset=CODE:ISSUER` implements x402 v2 with the official [`@x402/stellar`](https://www.npmjs.com/package/@x402/stellar) **exact** scheme:

1. Without payment: **HTTP 402** with a `PAYMENT-REQUIRED` header (network `stellar:testnet`, `payTo`, amount 1 XLM in stroops, asset = the native XLM Stellar Asset Contract).
2. Any x402 client (for example `@x402/fetch` with `ExactStellarScheme`) signs a Soroban authorization for that single transfer and retries with `PAYMENT-SIGNATURE`.
3. The server verifies the payment, **produces the report first, and only then settles** through the facilitator, so a failed report never costs the agent anything. The response carries `PAYMENT-RESPONSE` (the settlement transaction) plus the report and its Ed25519 attestation.

`scripts/pay-x402.ts` is a complete agent client with a spend cap (XLM only, at most 2 XLM per call).

### Legacy route: native payment with a memo challenge

The first version, kept for compatibility. `GET /api/v1/check?asset=CODE:ISSUER&payer=G...` (disabled with HTTP 503 and a clear message unless `PAY_TO` is set)

1. Without payment the server answers **HTTP 402** with payment requirements: price in XLM, `payTo`, and a 32-byte hash **memo** challenge. The challenge is `HMAC(secret, asset | payer | nonce | expiresAt)`: it is bound to the paying account (`payer`, which must be the transaction's source account) and to a random `nonce` that is only ever sent to that client and is never on-chain.
2. The agent sends a normal Stellar payment with that memo.
3. The agent retries with `X-PAYMENT: base64({"txHash": "...", "expiresAt": ..., "nonce": "..."})`.
4. The server verifies the transaction on Horizon (successful, native payment of at least the price to `payTo` from the payer, memo equals the challenge) and returns the full report plus an **Ed25519 attestation** signed with a Stellar key, so the result can be verified and cached by third parties.

If the report cannot be produced after the payment was verified (for example Horizon is down), the server answers **503** and releases the transaction hash, so the agent can retry with the same `X-PAYMENT` header: a payment is never consumed without a report.

The free and paid routes are rate limited per client (behind a proxy, set `TRUST_PROXY=1` so the client address is taken from `CF-Connecting-IP` / `X-Forwarded-For`); HTTP 429 carries `Retry-After`.

Replay protection is atomic: the transaction hash is reserved in memory *before* the Horizon lookup and released only if verification fails, so parallel requests with one hash cannot both be served. Spent hashes persist in `data/used-payments.json` (the directory is created at startup; if it cannot be written, the server logs a loud warning and runs memory-only).

This route follows the shape of x402 but settles with a native Stellar payment verified directly on Horizon. For interoperability, agents should use the standard `/api/x402/check` route above.

`GET /api/free/check?asset=...` returns the same findings without payment (rate limited, no attestation); the web UI uses it.

### On-chain proof (Stellar testnet)

| What | Value |
|---|---|
| Agent paid for a report (tx) | [`a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498`](https://stellar.expert/explorer/testnet/tx/a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498) (ledger 6251876, successful, hash memo) |
| Merchant (testnet) | `GBS7JWXTWDO7ABX2C6V7VIJCHPXL527AO7F7ETSX3GWOSCKCAWHQDOMJ` |
| Attestation signer (also the live demo's key, see `/api/health`) | `GBWJO4YPXNEP5W45TILH2DW3BRXAQPG2JOC2F2B7K2EJRZ2JFFYGHNG2` |

The demo run printed: report served, attestation signature valid, and a replay of the same payment rejected with HTTP 402.

### Soroban attestation registry (Stellar testnet)

`contracts/attestation-registry` (Rust, soroban-sdk 23) stores `Attestation { report_hash, asset_code, issuer, score, verdict, attester, ledger, timestamp }` keyed by the SHA-256 of a report. `record(...)` requires the attester's auth, rejects scores over 100 and refuses to overwrite an existing hash (first attester wins, nobody can rewrite it); `get(report_hash)` reads it back; each record emits an `attest` event. `cargo test` runs 7 contract tests.

| What | Value |
|---|---|
| Contract ID (testnet) | [`CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON`](https://stellar.expert/explorer/testnet/contract/CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON) |
| Deploy tx | [`3fd7d3412505d9b19098b8d00c1d4dae71c8edf499a77b0fd8b805e58e9350cf`](https://stellar.expert/explorer/testnet/tx/3fd7d3412505d9b19098b8d00c1d4dae71c8edf499a77b0fd8b805e58e9350cf) |
| Attestation tx (USDC report, score 100) | [`a87dfdf744cff751ea230448964c37ed95b51605b248b0d111e6550089d4b172`](https://stellar.expert/explorer/testnet/tx/a87dfdf744cff751ea230448964c37ed95b51605b248b0d111e6550089d4b172) |
| Report SHA-256 | `3ffdb2581da9a0de433f2391cdb7c20e110df0d49e9447c9f4c4650ff28fe7a9` |

`get` on that hash returned the stored record, and a second `record` for the same hash failed with contract error #1 (AlreadyRecorded). Enable it on the server with `REGISTRY_CONTRACT_ID=C...` (paid reports are then also recorded on-chain, fire-and-forget; failures never affect the response). The live demo runs with it on: the paid call of 2026-12-20 was recorded in tx `2b7e08e3...` above.

**Trust model, stated plainly.** The contract proves *who* recorded *which* report hash *when*, and that nobody can overwrite it. It does not decide whose opinion to trust: any account can record its own attestations, signed by itself. To rely on a record, a verifier (1) takes the `report` object from the paid response, (2) computes the SHA-256 of its compact JSON (`JSON.stringify(report)`, the same value the response returns as `attestation.sha256`) and calls `get(hash)`, (3) checks that `attester` equals the key it trusts (ours is published above and served at `/api/health`) and that `score` / `verdict` match the report. The off-chain Ed25519 attestation gives the same guarantee without the chain. Build: `stellar contract build`; record a demo attestation: `npx tsx scripts/record-demo.ts`.

## Design notes

- TypeScript on Node, Horizon over plain `fetch`, `@stellar/stellar-sdk` for keys, signing and the payment client. `smol-toml` parses `stellar.toml`.
- SSRF guard for the issuer-controlled `home_domain`: it must be a plain DNS name (numeric, hex and short IP spellings such as `127.1` or `0x7f.0.0.1` are rejected); the name is **resolved first** and refused if any address is private, loopback, link-local, CGNAT, multicast or reserved (IPv4 and IPv6, including IPv4-mapped forms); the connection is then **pinned to the validated addresses** (no second lookup, so no DNS rebinding); redirects are not followed; the body is read as a stream and aborted at 256 KiB.
- The registry of official issuers is verified live: `test/live.test.ts` fails if an issuer's `home_domain` stops matching.
- Known limits: scoring is a heuristic, not a guarantee. The registry is a curated static list (25 assets whose issuers' on-chain home_domain was checked against Horizon), not a live directory. Codes shared by several legitimate issuers (EURC, BTC, ETH) are flagged "high" rather than "critical" when used by an unlisted issuer. Holder concentration is exact only for assets with up to 200 holders because Horizon cannot sort holders by balance. `circle.com` blocks some regions, so Circle's toml can be unreachable; the report then says "could not verify" and relies on the registry.

## How it compares

What already exists, and what Token Scout adds:

- **Stellar Expert directory**: community-maintained names and scam tags for accounts. Token Scout *uses* it as one input (a flagged issuer is critical) and adds the checks the directory does not do.
- **Blockaid in Freighter and Lobstr** (since October 2024): transaction and token warnings inside those two wallets. Excellent for their users, but it lives inside the wallet UI; an independent agent, bot or third-party front-end cannot call it without a commercial contract.
- **RugCheck (Solana), Token Sniffer and GoPlus (EVM chains)**: the best-known token scanners elsewhere. Their core ideas (honeypot / "can I sell" simulation, holder concentration, authority flags) are what Token Scout brings to Stellar's own primitives.

| | Stellar Expert directory | Blockaid (Freighter, Lobstr) | RugCheck / Token Sniffer / GoPlus | **Token Scout** |
|---|---|---|---|---|
| Works on Stellar assets | Yes | Yes, inside those wallets | No (other chains) | **Yes** |
| Callable by any agent, no account or API key | Public read API, no verdict | No (wallet-embedded; enterprise API) | Varies (free tiers, API keys) | **Yes**: free route, MCP server, and pay-per-call over standard x402 (`@x402/stellar` exact scheme) |
| "Can holders actually cash out?" simulation | No | Not documented for Stellar | Yes (on their chains) | **Yes**: Horizon path to XLM, plus a stablecoin price sanity check |
| Stellar issuer flags explained (clawback, freeze, approval) and SEP-1 toml cross-check | Partly | Not documented | n/a | **Yes**, softened for identified regulated issuers |
| Reasons in plain English, every signal shown | Tags | Warning screen | Yes | **Yes** |
| Check a whole transaction before signing (new signer, account merge, every asset) | No | Yes, inside those wallets | Partly (EVM simulation tools) | **Yes**: `/api/free/guard` and an MCP tool any agent or wallet can call |
| Signed result a third party can verify | No | No | No | **Yes**: Ed25519 attestation; optional Soroban record |
| Open source, self-hostable | Directory data is open | No | No | **Yes** (MIT) |

Caveats: based on the vendors' public pages as of 2026-12-20; Blockaid, GoPlus and others have far larger data sets and teams than a hackathon project. Token Scout's edge is narrow: Stellar-native checks delivered to machines, with reasons and a signature.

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
