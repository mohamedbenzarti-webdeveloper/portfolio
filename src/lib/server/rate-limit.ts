import { createHash } from "node:crypto";

/**
 * Rate limiting for the AI assistant, to protect the Gemini free-tier quota.
 *
 * Shared store (recommended in production): a free Upstash Redis database,
 * reached through its REST API with plain fetch (no extra dependency).
 * Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or the KV_REST_API_URL /
 * KV_REST_API_TOKEN pair that the Vercel Marketplace integration creates).
 * Every serverless instance then shares the same counters.
 *
 * Without it, or if Redis can't be reached, counters are kept in memory. That
 * still slows down a single abusive visitor, but each Vercel instance has its own
 * memory, so the limits are only approximate. Gemini's own quota remains the hard cap.
 */

export const CHAT_LIMITS = {
  /** Questions per visitor per minute. */
  perMinute: 6,
  /** Questions per visitor per day. */
  perDay: 40,
  /** Questions for the whole site per day (stays under the free-tier daily quota). */
  globalPerDay: Number(process.env.CHAT_DAILY_LIMIT) > 0 ? Number(process.env.CHAT_DAILY_LIMIT) : 200,
};

export type RateLimitResult = { ok: true } | { ok: false; retryAfter: number; scope: "visitor" | "site" };

type Window = { key: string; limit: number; ttl: number; scope: "visitor" | "site" };

function windows(visitor: string, now: number): Window[] {
  const minute = Math.floor(now / 60_000);
  const day = new Date(now).toISOString().slice(0, 10);
  const secondsToMidnight = Math.ceil((Date.UTC(...utcTomorrow(now)) - now) / 1000);
  return [
    { key: `chat:v:${visitor}:m:${minute}`, limit: CHAT_LIMITS.perMinute, ttl: 60, scope: "visitor" },
    { key: `chat:v:${visitor}:d:${day}`, limit: CHAT_LIMITS.perDay, ttl: secondsToMidnight, scope: "visitor" },
    { key: `chat:site:d:${day}`, limit: CHAT_LIMITS.globalPerDay, ttl: secondsToMidnight, scope: "site" },
  ];
}

function utcTomorrow(now: number): [number, number, number] {
  const date = new Date(now);
  return [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1];
}

/** Anonymous visitor id: a hash of the IP address, so raw IPs are never stored. */
export function visitorId(request: Request) {
  const ip =
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  return createHash("sha256").update(`portfolio-chat:${ip}`).digest("hex").slice(0, 24);
}

function verdict(counts: number[], list: Window[]): RateLimitResult {
  for (let i = 0; i < list.length; i++) {
    if (counts[i] > list[i].limit) {
      return { ok: false, retryAfter: list[i].ttl, scope: list[i].scope };
    }
  }
  return { ok: true };
}

/* ---------------- Upstash Redis (shared across instances) ---------------- */

function redisConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL)?.trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN)?.trim();
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

async function redisCount(list: Window[]): Promise<number[] | null> {
  const config = redisConfig();
  if (!config) return null;
  const commands = list.flatMap((w) => [
    ["INCR", w.key],
    ["EXPIRE", w.key, String(w.ttl), "NX"],
  ]);
  try {
    const response = await fetch(`${config.url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(2_000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Redis responded with ${response.status}`);
    const results = (await response.json()) as { result?: unknown; error?: string }[];
    return list.map((_, i) => {
      const value = Number(results[i * 2]?.result);
      if (!Number.isFinite(value)) throw new Error(results[i * 2]?.error ?? "Unexpected Redis reply");
      return value;
    });
  } catch (error) {
    console.error("[chat] Rate-limit store unreachable, using in-memory limits:", error);
    return null;
  }
}

/* ---------------- In-memory fallback (per instance) ---------------- */

const memory = new Map<string, { count: number; expires: number }>();

function memoryCount(list: Window[], now: number): number[] {
  if (memory.size > 5_000) {
    for (const [key, entry] of memory) if (entry.expires <= now) memory.delete(key);
  }
  return list.map((w) => {
    const entry = memory.get(w.key);
    if (!entry || entry.expires <= now) {
      memory.set(w.key, { count: 1, expires: now + w.ttl * 1000 });
      return 1;
    }
    entry.count += 1;
    return entry.count;
  });
}

/** Counts one question for this visitor and tells whether it may be answered. */
export async function checkChatRateLimit(visitor: string): Promise<RateLimitResult> {
  const now = Date.now();
  const list = windows(visitor, now);
  const counts = (await redisCount(list)) ?? memoryCount(list, now);
  return verdict(counts, list);
}
