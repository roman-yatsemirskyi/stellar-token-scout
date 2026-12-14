# Stellar Token Scout

**A scam-asset checker for Stellar, with a pay-per-call API that AI agents can use.**

Anyone can issue a token called `USDC` on Stellar. Token Scout takes a `CODE:ISSUER` pair and answers: *is this the real thing, a look-alike, or a rug-pull setup?* It reads the ledger through Horizon, verifies the issuer's `stellar.toml` (SEP-1), simulates selling the asset for XLM, and returns a 0-100 score with plain-English reasons.

Built for **Stellar Hacks: Full Orbit**.

![Fake USDC flagged as a scam](docs/screenshots/fake-usdc.png)

## What it checks

| Area | Signal | Effect |
|---|---|---|
| Impersonation | Same code as a registered asset (USDC, EURC, AQUA, yUSDC, yXLM) from a different issuer; case/homoglyph look-alikes (`USDc`, `U5DC`); a credit asset named `XLM`; vanity issuer address spelling the code | critical / high |
| Issuer flags | `AUTH_CLAWBACK_ENABLED`, `AUTH_REVOCABLE`, `AUTH_REQUIRED`; issuer missing from ledger | high / medium |
| Issuer history | Account age (new = risky, 1y+ = bonus); locked issuer (no active signers) vs single-key control | +/- |
| SEP-1 `stellar.toml` | No `home_domain`; toml unreachable; toml lists a *different* issuer for the code; toml does not mention the asset; toml confirms exact code+issuer | high to positive |
| Liquidity | **Exit simulation**: Horizon `strict-send` path for 100 units to XLM (order book + AMM). No path = holders cannot cash out | high |
| Adoption | Holder count tiers; unsolicited-airdrop signature (claimable balances > holders) | +/- |
| Distribution | Top-holder share (exact for assets with up to 200 holders) | high / medium |
| Trading pattern | Many recent trades among very few accounts (wash trading) | high |

Scoring starts at 100, subtracts per finding, adds bonuses for verified signals. Any `critical` finding caps the score at 10. A check that cannot run (network error, unreachable official domain) is listed under **Could not verify** and is never counted as clean.

## Real-asset results (Stellar mainnet, read-only)

Reproduce with `npm run test:live`. Full output is in [`docs/samples/`](docs/samples).

| Asset | Score | Verdict | Why |
|---|---|---|---|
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
npm run check -- USDC:GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC --json
# exit codes: 0 legit, 1 caution, 3 high-risk/scam, 2 usage error

# 2. Tests
npm test            # 28 offline unit tests (mocked Horizon)
npm run test:live   # 5 tests against real mainnet assets

# 3. Web UI + paid API
npm run keys        # creates a throwaway TESTNET merchant/agent/attestation keypair (friendbot funded, git-ignored)
# PAY_TO = merchant public key printed above (see .env.example for the other optional variables)
PAY_TO=G... npm run serve
# open http://localhost:8787

# 4. Agent demo: pays the 402 challenge on testnet and fetches the signed report
npm run demo:pay -- USDC:GDXCM4ASYQJMNLEXO7NO2BLGXB2FQBHH6AXBQEDIWCGPPAKCZVYEUSDC
```

## Paid endpoint for agents (x402-style, on Stellar)

`GET /api/v1/check?asset=CODE:ISSUER`

1. Without payment the server answers **HTTP 402** with payment requirements (price in XLM, `payTo`, a 32-byte hash **memo** challenge bound to the asset and an expiry).
2. The agent sends a normal Stellar payment with that memo.
3. The agent retries with `X-PAYMENT: base64({"txHash": "...", "expiresAt": ...})`.
4. The server verifies the transaction on Horizon (successful, native payment of at least the price to `payTo`, memo equals the HMAC challenge, not replayed) and returns the full report plus an **Ed25519 attestation** signed with a Stellar key, so the result can be verified and cached by third parties.

This follows the shape of the x402 protocol (402 + payment header + settlement response) but settles with a native Stellar payment verified directly on Horizon rather than through an x402 facilitator. It is not a facilitator-compatible x402 implementation; we say so rather than overclaim.

`GET /api/free/check?asset=...` returns the same findings without payment (rate limited, no attestation); the web UI uses it.

### On-chain proof (Stellar testnet)

| What | Value |
|---|---|
| Agent paid for a report (tx) | [`a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498`](https://stellar.expert/explorer/testnet/tx/a2a05c20d658ea42d2db8458f6f94e8db8cf51c5b0cbd66a72d6b731db79b498) (ledger 6251876, successful, hash memo) |
| Merchant (testnet) | `GBS7JWXTWDO7ABX2C6V7VIJCHPXL527AO7F7ETSX3GWOSCKCAWHQDOMJ` |
| Attestation signer | `GBWJO4YPXNEP5W45TILH2DW3BRXAQPG2JOC2F2B7K2EJRZ2JFFYGHNG2` |

The demo run printed: report served, attestation signature valid, and a replay of the same payment rejected with HTTP 402.
No Soroban contract is deployed; the on-chain component is the payment settlement.

## Design notes

- TypeScript on Node, Horizon over plain `fetch`, `@stellar/stellar-sdk` for keys, signing and the payment client. `smol-toml` parses `stellar.toml`.
- SSRF guard: `home_domain` must be a public DNS name; no IPs, `localhost`, redirects, or bodies over 256 KiB.
- The registry of official issuers is verified live: `test/live.test.ts` fails if an issuer's `home_domain` stops matching.
- Known limits: scoring is a heuristic, not a guarantee. The registry is small (5 assets). Holder concentration is exact only for assets with up to 200 holders because Horizon cannot sort holders by balance. `circle.com` blocks some regions, so Circle's toml can be unreachable; the report then says "could not verify" and relies on the registry.

## AI disclosure

This project was designed and written with the help of an AI coding assistant (Claude, by Anthropic), directed and reviewed by the team. All code was written during the hackathon window; see the git history. Tests were run against live Stellar mainnet and testnet, and the transaction above was produced by the demo script.

## License

MIT
