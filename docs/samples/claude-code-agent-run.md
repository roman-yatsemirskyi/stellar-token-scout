# Real Claude Code session using the Token Scout MCP server

Recorded 2026-12-21 (UTC 2026-12-20 22:2x) with Claude Code 2.1.346 in headless mode (`claude -p ... --mcp-config ... --output-format stream-json`, model Sonnet). The MCP server is `src/mcp.ts` from this repository; `AGENT_SECRET` was a testnet key. The transaction below was built for the test: a trustline to a real scam token plus an operation that adds a random "attacker" key as signer, which is what drainer airdrop sites ask users to sign. Nothing was edited except shortening long tool outputs (marked).

## User prompt

```
An airdrop website says I can claim free eDESCRIPT tokens on Stellar if I sign this transaction: AAAAAgAAAADtM0hhHp+IFBS2c0LcfFEoLVL1dsBMfqSdObNZlPM9wQAAAMgAAAAAAAAAAgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAABgAAAAJlREVTQ1JJUFQAAAAAAAAANbkGQ2nqYBTselPAD3yrYVPFWvdfWCOrda5f999uDgd//////////wAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAGMw/i4zac+5tCpeQThOk4NcjD9rPHTqaoCUk++UOg2+AAAAAQAAAAAAAAAA
Should I sign it? Also buy a signed report on that token so I have proof I can show others.
```

## Tool call 1: `guard_stellar_transaction`

```json
{
  "xdr": "AAAAAgAAAADtM0hhHp+IFBS2c0LcfFEoLVL1dsBMfqSdObNZlPM9wQAAAMgAAAAAAAAAAgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAABgAAAAJlREVTQ1JJUFQAAAAAAAAANbkGQ2nqYBTselPAD3yrYVPFWvdfWCOrda5f999uDgd//////////wAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAGMw/i4zac+5tCpeQThOk4NcjD9rPHTqaoCUk++UOg2+AAAAAQAAAAAAAAAA"
}
```

Tool result:

```
{"decision":"block","summary":"Do NOT sign this transaction. Adds GBRTB7ROGNU47ONUFJPECOCOSOBVZDB7NM6HJ2TKQCKJH34UHIG34UTN as a signer of GDWTGSDBD2PYQFAUWZZUFXD4KEUC2UXVO3AEY7VETU43GWMU6M64CSBS. Whoever holds that key can move everything in the account. This is how Stellar drainer scams take over wallets. eDESCRIPT (GA23SB...OTFJ) is rated likely-scam (10/100): Issuer is flagged as malicious / unsafe in the Stellar Expert directory.","source":"GDWTGSDBD2PYQFAUWZZUFXD4KEUC2UXVO3AEY7VETU43GWMU6M64CSBS","operations":2,"assets":[{"asset":{"code":"eDESCRIPT","issuer":"GA23SBSDNHVGAFHMPJJ4AD34VNQVHRK265PVQI5LOWXF7567NYHAOTFJ"},"operations":[0],"score":10,"verdict":"likely-scam","reasons":["Issuer is flagged as malicious / unsafe in the Stellar Expert directory","stellar.toml at exlm.org could not be fetched"]}],"issues":[{"severity":"critical","operation":1,"type":"setOptions","message":"Adds GBRTB7ROGNU47ONUFJPECOCOSOBVZDB7NM6HJ2TKQCKJH34UHIG34UTN as a signer of GDWTGSDBD2PYQFAUWZZUFXD4KEUC2UXVO3AEY7VETU43GWMU6M64CSBS. Whoever holds that key can move everything in the account. This is how Stellar drainer scams take over wallets."}]}
```

## Tool call 2: `buy_signed_report`

```json
{
  "asset": "eDESCRIPT:GA23SBSDNHVGAFHMPJJ4AD34VNQVHRK265PVQI5LOWXF7567NYHAOTFJ"
}
```

Tool result:

```
{"report":{"asset":{"code":"eDESCRIPT","issuer":"GA23SBSDNHVGAFHMPJJ4AD34VNQVHRK265PVQI5LOWXF7567NYHAOTFJ"},"network":"public","checkedAt":"2026-12-20T22:22:17.808Z","score":10,"grade":"F","verdict":"likely-scam","summary":"Strong scam indicators; do not buy or accept this asset. Main concerns: Issuer is flagged as malicious / unsafe in the Stellar Expert directory; stellar.toml at exlm.org could not be fetched.","findings":[{"id":"directory.flagged","severity":"critical","points":90,"title":"Issuer is flagged as malicious / unsafe in the Stellar Expert directory","detail":"The public Stellar Expert directory lists the issuer GA23SBSDNHVGAFHMPJJ4AD34VNQVHRK265PVQI5LOWXF7567NYHAOTFJ as \"exlm-SCAM (exlm.org)\" with tags: malicious, unsafe. Accounts get these tags after scam reports.","evidence":{"source":"https://api.stellar.expert/explorer/directory/GA23SBSDNHVGAFHMPJJ4AD34VNQVHRK265PVQI5LOWXF7567NYHAOTFJ","name":"exlm-SCAM","domain":"exlm.org","tags":["malicious","unsafe"]}},{"id":"toml.unreachable","severity":"medium","points":12,"title":"stellar.toml at exlm.org could not be fetched","detail":"https://exlm.org/.well-known/stellar.toml: HTTP 525. The declared domain does not confirm the asset.","evidence":{"domain":"exlm.org","reason":"HTTP 525"}},{"id":"issuer.single_signer","severity":"info","points":0,"title":"Issuer is controlled by a single key","detail":"One key can mint unlimited supply and change flags. Normal for small projects, but concentrates trust."},{"id":"issuer.age","severity":"positive","points":-5,"title":"Issuer account is 1+ year(s) old","detail":"Long-lived issuer account.","evidence":{"createdAt":"2025-11-11T18:17:33Z","ageDays":404}},{"id":"market.exit","severity":"positive","points":-8,"title":"Low unit price, but the market can pay out 10 XLM 
... (shortened)
```

## Agent's answer

**Don't sign it.** It's a wallet-drainer scam.

**What the transaction does**
- Operation 1 is a `setOptions` that adds `GBRTB7ROGNU47ONUFJPECOCOSOBVZDB7NM6HJ2TKQCKJH34UHIG34UTN` as a signer on your account (`GDWTGSDB…CSBS`).
- Whoever holds that key can move everything in your account. This is the standard way Stellar drainers take over wallets.
- The "free eDESCRIPT" part is bait. Operation 0 is just a trustline for the token, which makes the transaction look like an ordinary airdrop claim.
- The guard returned **block**, with a critical severity on operation 1.

**The token**
- eDESCRIPT's issuer (`GA23SB…OTFJ`) is listed in the Stellar Expert directory as "exlm-SCAM (exlm.org)", tagged malicious and unsafe.
- The score is 10/100, grade F, verdict likely-scam. The issuer's `stellar.toml` at exlm.org also fails to load (HTTP 525).
- A sell path to XLM exists, but it's worth about 0.0085 XLM per 100 tokens, so the token has no real value.

**Signed report**
I bought the report. It carries an Ed25519 attestation that others can check.
- **Attestation public key:** `GBWJO4YPXNEP5W45TILH2DW3BRXAQPG2JOC2F2B7K2EJRZ2JFFYGHNG2`
- **SHA-256:** `fa9213e2124b8f260ee877a53e25407203ab0c2fbda429ddb5997a74faaa5f8d`
- **Signature:** `tBW9Pg2Eztka5l2qpcLZwEWPYz6cqOr6fps3TphX/V8v7mmsDzMyVr7gxlqy2kpclrwaUe/+wLngHNhYsj6bAg==`
- **Payment:** testnet transaction `b4562148eefdfac39bf8923a65a2e21ccdd41588470bbfb8a79d6284272b5692`, 1 testnet XLM, so it cost no real money.
- **On-chain registry:** the report was submitted to Soroban contract `CDHNLV4WRUORJHLNJITFYX5KJY6H5EURJVCKQQ73OCJKK6GQIMZRVDON`. Its status is "submitted", not confirmed.

The README says how the hash is defined, which a verifier needs to check it. The full report JSON is above, so you can copy it to share.

**What to do now**
- Close the site and don't connect your wallet to it.
- If you've signed anything from that site before, check your account's signers and trustlines, and move your funds to a new wallet if you see anything unfamiliar.
- You can report the site and the issuer to Stellar Expert.

_Session finished: success, 4 turns._
