import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { parse } from "smol-toml";
import { isPrivateIp } from "./netguard.js";
import type { TomlResult } from "./types.js";

export const MAX_TOML_BYTES = 256 * 1024;
const TIMEOUT_MS = 10_000;

/**
 * A home_domain must be a plain DNS name: no scheme, port, path, IP literal (decimal, hex, octal or
 * short forms such as 127.1 / 0x7f.0.0.1 / 10.1), localhost or internal suffixes. The last label
 * (TLD) must start with a letter, which no numeric/hex IP spelling does.
 */
export function isSafeDomain(domain: string): boolean {
  if (domain.length > 253 || !/^[a-z0-9.-]+$/i.test(domain)) return false;
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return false;
  const labels = domain.split(".");
  if (labels.some((l) => l.length === 0 || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return false;
  if (!/^[a-z][a-z0-9-]*$/i.test(labels[labels.length - 1])) return false;
  if (/(^|\.)(localhost|local|internal|lan|localdomain|home|corp|intranet|arpa)$/i.test(domain)) return false;
  return true;
}

export type Resolver = (host: string) => Promise<string[]>;
const defaultResolve: Resolver = async (h) => (await lookup(h, { all: true, verbatim: true })).map((a) => a.address);

/** A minimal response shape that both the pinned HTTPS transport and an injected fetch can produce. */
interface RawResponse {
  status: number;
  contentLength: number | null;
  body: AsyncIterable<Uint8Array> | null;
  abort: () => void;
}
export type Transport = (url: string, host: string, addresses: string[], signal: AbortSignal) => Promise<RawResponse>;

/** Production transport: connects ONLY to the pre-validated addresses (no second DNS lookup, so no rebinding). */
const pinnedTransport: Transport = (url, host, addresses, signal) =>
  new Promise((resolve, reject) => {
    const req = request(url, {
      method: "GET", signal, servername: host,
      headers: { accept: "text/plain, application/toml", "user-agent": "stellar-token-scout/0.1" },
      lookup: (_h, _o, cb) => (_o as { all?: boolean })?.all
        ? (cb as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, addresses.map((a) => ({ address: a, family: a.includes(":") ? 6 : 4 })))
        : cb(null, addresses[0], addresses[0].includes(":") ? 6 : 4),
    }, (res) => {
      const cl = Number(res.headers["content-length"]);
      resolve({ status: res.statusCode ?? 0, contentLength: Number.isFinite(cl) ? cl : null, body: res, abort: () => res.destroy() });
    });
    req.on("error", reject);
    req.end();
  });

/** Adapter so tests can inject a fetch implementation. Resolution is still validated first. */
export const fetchTransport = (fetchImpl: typeof fetch): Transport => async (url, _host, _addrs, signal) => {
  const res = await fetchImpl(url, { redirect: "manual", headers: { accept: "text/plain, application/toml" }, signal });
  const cl = Number(res.headers.get("content-length"));
  return {
    status: res.status, contentLength: Number.isFinite(cl) && res.headers.has("content-length") ? cl : null,
    body: res.body as unknown as AsyncIterable<Uint8Array> | null, abort: () => { void res.body?.cancel().catch(() => {}); },
  };
};

class TooLarge extends Error {}

/** Reads the body in chunks and aborts as soon as the byte limit is exceeded. */
export async function readLimited(res: Pick<RawResponse, "body" | "abort">, max = MAX_TOML_BYTES): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (res.body) {
    for await (const c of res.body) {
      total += c.byteLength;
      if (total > max) { res.abort(); throw new TooLarge(); }
      chunks.push(c);
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

export interface FetchTomlOptions { resolve?: Resolver; transport?: Transport }

/** Fetches and parses https://<domain>/.well-known/stellar.toml (SEP-1) with SSRF guards. */
export async function fetchToml(domain: string, opts: FetchTomlOptions = {}): Promise<TomlResult> {
  const url = `https://${domain}/.well-known/stellar.toml`;
  if (!isSafeDomain(domain)) return { ok: false, url, reason: "home_domain is not a valid public DNS name" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const addresses = await (opts.resolve ?? defaultResolve)(domain);
    if (addresses.length === 0) return { ok: false, url, reason: "domain does not resolve" };
    const bad = addresses.find(isPrivateIp);
    if (bad) return { ok: false, url, reason: `domain resolves to a non-public address (${bad}); refusing to connect` };
    const res = await (opts.transport ?? pinnedTransport)(url, domain, addresses, controller.signal);
    if (res.status >= 300 && res.status < 400) { res.abort(); return { ok: false, url, reason: `redirected (HTTP ${res.status}); SEP-1 forbids following` }; }
    if (res.status < 200 || res.status >= 300) { res.abort(); return { ok: false, url, reason: `HTTP ${res.status}` }; }
    if (res.contentLength !== null && res.contentLength > MAX_TOML_BYTES) { res.abort(); return { ok: false, url, reason: "stellar.toml larger than 256 KiB" }; }
    const buf = await readLimited(res);
    const data = parse(new TextDecoder().decode(buf)) as Record<string, unknown>;
    return { ok: true, url, data };
  } catch (e) {
    if (e instanceof TooLarge) return { ok: false, url, reason: "stellar.toml larger than 256 KiB" };
    const msg = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
    return { ok: false, url, reason: msg };
  } finally {
    clearTimeout(timer);
  }
}
