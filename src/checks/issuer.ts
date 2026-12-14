import { KNOWN_ASSETS } from "../known.js";
import type { Context, Finding } from "../types.js";

const DAY = 86_400_000;

/** Issuer account checks: existence, authorization flags, age, signer / lock status. */
export async function checkIssuer(ctx: Context): Promise<Finding[]> {
  const { asset, horizon, now } = ctx;
  const acct = await horizon.getOrNull(`/accounts/${asset.issuer}`);
  if (!acct) {
    return [{
      id: "issuer.missing", severity: "critical", points: 60,
      title: "Issuer account does not exist",
      detail: "The issuing account is not on the ledger (never created or merged). The asset can no longer be issued or administered and may be abandoned.",
    }];
  }
  const out: Finding[] = [];
  const f = acct.flags ?? {};

  if (f.auth_clawback_enabled) {
    out.push({
      id: "issuer.clawback", severity: "high", points: 25,
      title: "Issuer can claw back tokens",
      detail: "AUTH_CLAWBACK_ENABLED is set: the issuer can forcibly take this asset from any holder's wallet at any time.",
      evidence: { flags: f },
    });
  }
  const official = KNOWN_ASSETS.some((k) => k.issuer === asset.issuer);
  if (f.auth_revocable && official) {
    out.push({ id: "issuer.revocable", severity: "info", points: 0, title: "Issuer can freeze holders (AUTH_REVOCABLE)", detail: "Expected for a regulated issuer: freezes are used for sanctions/compliance. Registered as an official issuer, so not penalized." });
  } else if (f.auth_revocable) {
    out.push({
      id: "issuer.revocable", severity: "medium", points: 12,
      title: "Issuer can freeze holders (AUTH_REVOCABLE)",
      detail: "The issuer can revoke a holder's authorization, freezing their balance. Regulated stablecoins do this for compliance; for an unknown token it is a rug-pull lever.",
    });
  }
  if (f.auth_required) {
    out.push({
      id: "issuer.auth_required", severity: "low", points: 4,
      title: "Holders need issuer approval (AUTH_REQUIRED)",
      detail: "Every new holder must be approved by the issuer before they can receive the asset.",
    });
  }

  // Account age from the first operation on the account.
  try {
    const ops = await horizon.get(`/accounts/${asset.issuer}/operations`, { order: "asc", limit: 1 });
    const created = ops._embedded?.records?.[0]?.created_at as string | undefined;
    if (created) {
      const ageDays = Math.floor((now().getTime() - new Date(created).getTime()) / DAY);
      if (ageDays < 7) {
        out.push({ id: "issuer.age", severity: "high", points: 20, title: `Issuer account is only ${ageDays} day(s) old`, detail: "Brand-new issuers have no track record; most Stellar scam tokens are launched from fresh accounts.", evidence: { createdAt: created, ageDays } });
      } else if (ageDays < 60) {
        out.push({ id: "issuer.age", severity: "medium", points: 10, title: `Issuer account is ${ageDays} days old`, detail: "A young issuer has a short track record.", evidence: { createdAt: created, ageDays } });
      } else if (ageDays >= 365) {
        out.push({ id: "issuer.age", severity: "positive", points: -5, title: `Issuer account is ${Math.floor(ageDays / 365)}+ year(s) old`, detail: "Long-lived issuer account.", evidence: { createdAt: created, ageDays } });
      }
    }
  } catch { /* age is an optional signal */ }

  // Lock status: master key weight 0 and no other signer = issuer can never act again.
  const signers: Array<{ weight: number; key: string; type: string }> = acct.signers ?? [];
  const active = signers.filter((s) => s.weight > 0);
  const med = acct.thresholds?.med_threshold ?? 0;
  if (active.length === 0 || (f.auth_immutable && active.length <= 1)) {
    out.push({
      id: "issuer.locked", severity: "positive", points: -8,
      title: "Issuer is locked",
      detail: "The issuer account cannot change its flags or issue more supply (no active signers or immutable).",
    });
  } else if (active.length === 1 && med <= 1) {
    out.push({
      id: "issuer.single_signer", severity: "info", points: 0,
      title: "Issuer is controlled by a single key",
      detail: "One key can mint unlimited supply and change flags. Normal for small projects, but concentrates trust.",
    });
  }
  return out;
}
