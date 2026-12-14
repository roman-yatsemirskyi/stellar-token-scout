import type { Finding, Report, Verdict } from "./types.js";

export function gradeFor(score: number): Report["grade"] {
  return score >= 85 ? "A" : score >= 70 ? "B" : score >= 50 ? "C" : score >= 30 ? "D" : "F";
}

export function verdictFor(score: number, findings: Finding[]): Verdict {
  if (findings.some((f) => f.severity === "critical")) return "likely-scam";
  if (score >= 75) return "likely-legit";
  if (score >= 50) return "caution";
  if (score >= 25) return "high-risk";
  return "likely-scam";
}

export function summarize(verdict: Verdict, findings: Finding[]): string {
  const bad = findings.filter((f) => f.points > 0).sort((a, b) => b.points - a.points).slice(0, 3).map((f) => f.title);
  const good = findings.filter((f) => f.points < 0).length;
  const head = {
    "likely-legit": "No strong scam signals; looks like an established asset.",
    caution: "Mixed signals; verify the issuer yourself before holding meaningful value.",
    "high-risk": "Multiple risk signals; avoid unless you know the issuer.",
    "likely-scam": "Strong scam indicators; do not buy or accept this asset.",
  }[verdict];
  return bad.length ? `${head} Main concerns: ${bad.join("; ")}.` : `${head} ${good} positive signal(s).`;
}

/** Start at 100, subtract deductions, add bonuses; clamp to 0..100. Any critical finding caps the score at 10. */
export function computeScore(findings: Finding[]): number {
  let s = 100 - findings.reduce((t, f) => t + f.points, 0);
  s = Math.max(0, Math.min(100, s));
  if (findings.some((f) => f.severity === "critical")) s = Math.min(s, 10);
  return Math.round(s);
}
