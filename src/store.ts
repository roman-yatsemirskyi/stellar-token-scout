import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What the payment flow needs from a replay store (UsedStore, or an in-memory double in tests). */
export interface UsedLike { has(h: string): boolean; add(h: string): unknown; delete(h: string): unknown; save(): void }

export type Warn = (msg: string) => void;

/**
 * Set of spent payment hashes, persisted to a JSON file so a restart does not re-open paid receipts.
 * Persistence problems are never silent: they are reported through `warn` and exposed as `persistent`.
 */
export class UsedStore {
  private readonly set = new Set<string>();
  /** False when the data directory is unusable: replay protection then lives in memory only. */
  persistent = true;

  constructor(private readonly file: string | null, private readonly warn: Warn = (m) => console.warn(m)) {
    if (!file) { this.persistent = false; warn("[store] no persistence file configured: payment replay protection is MEMORY-ONLY and resets on restart"); return; }
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (existsSync(file)) {
        const arr: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (Array.isArray(arr)) for (const h of arr) if (typeof h === "string") this.set.add(h);
      }
    } catch (e) {
      this.persistent = false;
      warn(`[store] cannot use ${file} (${e instanceof Error ? e.message : e}): payment replay protection is MEMORY-ONLY and resets on restart`);
    }
  }

  has(h: string) { return this.set.has(h); }
  add(h: string) { this.set.add(h); return this; }
  delete(h: string) { return this.set.delete(h); }
  get size() { return this.set.size; }

  /** Writes the set atomically (tmp file + rename). Failure is logged and flips `persistent` off. */
  save() {
    if (!this.file) return;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify([...this.set]));
      renameSync(tmp, this.file);
      this.persistent = true;
    } catch (e) {
      this.persistent = false;
      this.warn(`[store] failed to persist used payments to ${this.file}: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** Sliding-window rate limiter whose map is swept so it cannot grow without bound. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastSweep = 0;
  constructor(private readonly windowMs = 60_000, private readonly maxKeys = 10_000) {}

  /** Records a hit; returns true if the key is now over `max` within the window. */
  limited(key: string, max: number, now = Date.now()): boolean {
    if (now - this.lastSweep > this.windowMs || this.hits.size > this.maxKeys) this.sweep(now);
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) return true; // under flood, fail closed rather than grow
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    arr.push(now);
    this.hits.set(key, arr);
    return arr.length > max;
  }

  sweep(now = Date.now()) {
    this.lastSweep = now;
    for (const [k, arr] of this.hits) if (arr.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
  }

  get size() { return this.hits.size; }
}
