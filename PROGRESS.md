# PROGRESS (state for continuation) - 2026-12-14

## Done (all committed, 6 commits in the window)
- Core checks (src/checks): known-asset impersonation/look-alike/fake XLM, issuer flags+age+lock, SEP-1 toml, market (holders, concentration, exit sim, wash trading, claimable spam).
- CLI, web UI (public/index.html), server (src/server.ts), x402-style paid endpoint + signed attestation, testnet agent demo.
- Tests: 28 offline (npm test), 5 live mainnet (npm run test:live) - all green.
- README with How to run, real-asset table, testnet tx proof (a2a05c20...b498).

## Remaining before submit
1. Create PUBLIC GitHub repo and push (gh CLI not installed here; need login/token - ask controller). 
2. Optional strength: Soroban contract (on-chain registry of attested scores) -> contract ID. Not needed for rules, but raises "innovation".
3. Optional: hosted demo (cloud), short video, more known assets in registry, mainnet-agnostic multi-issuer toml checks, MCP tool wrapper.
4. Court (10 judges + cherry, all 5) per Hackathon\court\cases. Then payout Stellar address from controller (DO NOT invent). Then DoraHacks submission.

## Secrets
.testnet-keys.json (git-ignored) holds throwaway TESTNET keys only (merchant/agent/attestation).
data/used-payments.json is git-ignored replay store.
