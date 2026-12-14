import { parse } from "smol-toml";
import type { TomlResult } from "./types.js";

const MAX_BYTES = 256 * 1024;

/** A home_domain must be a plain DNS name: no scheme, port, path, IP literal or localhost. */
export function isSafeDomain(domain: string): boolean {
  if (domain.length > 253 || !/^[a-z0-9.-]+$/i.test(domain)) return false;
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return false;
  if (/^\d+(\.\d+){3}$/.test(domain)) return false;
  if (/(^|\.)(localhost|local|internal|lan)$/i.test(domain)) return false;
  return true;
}

/** Fetches and parses https://<domain>/.well-known/stellar.toml (SEP-1) with SSRF guards. */
export async function fetchToml(domain: string, fetchImpl: typeof fetch = fetch): Promise<TomlResult> {
  const url = `https://${domain}/.well-known/stellar.toml`;
  if (!isSafeDomain(domain)) return { ok: false, url, reason: "home_domain is not a valid public DNS name" };
  try {
    const res = await fetchImpl(url, {
      redirect: "manual",
      headers: { accept: "text/plain, application/toml", "user-agent": "stellar-token-scout/0.1" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 300 && res.status < 400) return { ok: false, url, reason: `redirected (HTTP ${res.status}); SEP-1 forbids following` };
    if (!res.ok) return { ok: false, url, reason: `HTTP ${res.status}` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) return { ok: false, url, reason: "stellar.toml larger than 256 KiB" };
    const data = parse(new TextDecoder().decode(buf)) as Record<string, unknown>;
    return { ok: true, url, data };
  } catch (e) {
    return { ok: false, url, reason: e instanceof Error ? e.message : String(e) };
  }
}
