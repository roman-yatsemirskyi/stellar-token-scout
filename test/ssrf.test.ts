import { describe, expect, it } from "vitest";
import { fetchToml, fetchTransport, isSafeDomain, MAX_TOML_BYTES } from "../src/toml.js";
import { isPrivateIp } from "../src/netguard.js";

describe("isSafeDomain bypasses", () => {
  it.each(["127.1", "0x7f.0.0.1", "10.1", "0177.0.0.1", "2130706433", "0x7f000001", "1.2.3.4", "a.0x7f", "foo.123", "[::1]", "::1", "a..b.com", "-a.com", "a-.com", "foo.localhost", "x.internal", "x.arpa"])(
    "rejects %s", (d) => expect(isSafeDomain(d)).toBe(false));
  it("accepts ordinary domains", () => {
    for (const d of ["circle.com", "aqua.network", "ultracapital.xyz", "a-b.example.co.uk", "xn--bcher-kva.example"]) expect(isSafeDomain(d)).toBe(true);
  });
});

describe("isPrivateIp", () => {
  it.each(["127.0.0.1", "127.1.2.3", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2001:db8::1", "2002:7f00:1::1", "not-an-ip"])(
    "private/reserved: %s", (ip) => expect(isPrivateIp(ip)).toBe(true));
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "104.18.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8"])(
    "public: %s", (ip) => expect(isPrivateIp(ip)).toBe(false));
});

const okTransport = fetchTransport(async () => new Response("VERSION=\"2.0.0\"", { status: 200 }));

describe("fetchToml DNS validation", () => {
  it("rejects a name that resolves to a private address and never connects", async () => {
    let connected = false;
    const r = await fetchToml("rebind.example.com", { resolve: async () => ["127.0.0.1"], transport: async (...a) => { connected = true; return okTransport(...a); } });
    expect(r.ok).toBe(false);
    expect(connected).toBe(false);
  });
  it("rejects when ANY resolved address is private (mixed answers)", async () => {
    let connected = false;
    const r = await fetchToml("mixed.example.com", { resolve: async () => ["8.8.8.8", "169.254.169.254"], transport: async (...a) => { connected = true; return okTransport(...a); } });
    expect(r.ok).toBe(false);
    expect(connected).toBe(false);
  });
  it("rejects private IPv6 answers", async () => {
    for (const ip of ["::1", "fd00::1", "::ffff:192.168.0.1"]) expect((await fetchToml("v6.example.com", { resolve: async () => [ip], transport: okTransport })).ok).toBe(false);
  });
  it("rejects numeric hosts before any DNS lookup", async () => {
    let resolved = false;
    for (const d of ["127.1", "0x7f.0.0.1", "10.1"]) {
      const r = await fetchToml(d, { resolve: async () => { resolved = true; return ["8.8.8.8"]; }, transport: okTransport });
      expect(r.ok).toBe(false);
    }
    expect(resolved).toBe(false);
  });
  it("fetches when all addresses are public", async () => {
    const r = await fetchToml("good.example.com", { resolve: async () => ["8.8.8.8"], transport: okTransport });
    expect(r).toMatchObject({ ok: true, data: { VERSION: "2.0.0" } });
  });
  it("does not follow redirects", async () => {
    const t = fetchTransport(async () => new Response("", { status: 302, headers: { location: "http://127.0.0.1/" } }));
    expect((await fetchToml("good.example.com", { resolve: async () => ["8.8.8.8"], transport: t })).ok).toBe(false);
  });
});

describe("fetchToml streaming size limit", () => {
  it("aborts an endless body once the limit is exceeded", async () => {
    let pulled = 0, cancelled = false;
    const chunk = new Uint8Array(64 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(c) { pulled++; c.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    const t = fetchTransport(async () => new Response(stream, { status: 200 }));
    const r = await fetchToml("big.example.com", { resolve: async () => ["8.8.8.8"], transport: t });
    expect(r).toMatchObject({ ok: false, reason: "stellar.toml larger than 256 KiB" });
    expect(pulled * chunk.byteLength).toBeLessThan(MAX_TOML_BYTES + 4 * chunk.byteLength + 1);
    expect(cancelled).toBe(true);
  });
  it("rejects early on an oversized Content-Length without reading the body", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(10)); } });
    const t = fetchTransport(async () => new Response(stream, { status: 200, headers: { "content-length": String(MAX_TOML_BYTES + 1) } }));
    const r = await fetchToml("big.example.com", { resolve: async () => ["8.8.8.8"], transport: t });
    expect(r.ok).toBe(false);
    expect(pulled).toBeLessThanOrEqual(2);
  });
});
