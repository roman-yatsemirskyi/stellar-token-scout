import type { Report } from "./types.js";

const ICON = { critical: "[CRITICAL]", high: "[HIGH]    ", medium: "[MEDIUM]  ", low: "[LOW]     ", info: "[INFO]    ", positive: "[OK]      " } as const;

export function renderText(r: Report): string {
  const lines = [
    `${r.asset.code}:${r.asset.issuer}  (${r.network})`,
    `Score ${r.score}/100  Grade ${r.grade}  Verdict: ${r.verdict.toUpperCase()}`,
    r.summary, "",
  ];
  for (const f of r.findings) lines.push(`${ICON[f.severity]} ${f.title}${f.points ? `  (${f.points > 0 ? "-" : "+"}${Math.abs(f.points)})` : ""}`, `           ${f.detail}`);
  if (r.unverified.length) lines.push("", "Could not verify:", ...r.unverified.map((u) => `  - ${u}`));
  return lines.join("\n");
}
