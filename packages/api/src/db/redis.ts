import { Redis } from "ioredis";
import { env } from "../config/env.js";

export const redis = new Redis(env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: 1,
  lazyConnect: true,
  // Redis is optional: a missing or unreachable server must never add seconds to a request.
  // Without the offline queue the client rejects immediately, so callers fall back to Postgres.
  enableOfflineQueue: false,
  connectTimeout: 2000,
  commandTimeout: 2000,
});
redis.on("error", () => undefined); // Redis is an optimisation: callers fall back to Postgres.

// A cold client rejects commands until its connection is ready, so the first cache write used
// to be dropped and the next request was a miss. Cache calls therefore wait briefly for the
// connection instead of firing into it. The wait is capped to keep an unreachable server cheap.
const READY_TIMEOUT_MS = 500;
let connecting: Promise<boolean> | null = null;

function connect(): Promise<boolean> {
  if (!connecting) connecting = redis.connect().then(() => true).catch(() => false);
  return connecting;
}

function isReady(): boolean {
  return redis.status === "ready";
}

/** True when Redis is ready; waits at most READY_TIMEOUT_MS so an unreachable server stays cheap. */
async function usable(): Promise<boolean> {
  if (!env.REDIS_URL) return false;
  if (isReady()) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    const connected = await Promise.race([connect(), timeout]);
    return connected && redis.status === "ready";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function startRedis(): void {
  if (env.REDIS_URL) void connect();
}

export async function cacheGet(key: string): Promise<string | null> {
  try {
    if (!(await usable())) return null;
    return await redis.get(key);
  } catch {
    return null;
  }
}
export async function cacheSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  try {
    if (!(await usable())) return;
    await redis.set(key, value, "EX", ttlSeconds);
  } catch {
    /* ignore */
  }
}
export async function cacheDel(key: string): Promise<void> {
  try {
    if (!(await usable())) return;
    await redis.del(key);
  } catch {
    /* ignore */
  }
}

const FEED_VERSION_KEY = "feed:ver";

/** Feed cache keys embed this counter; bumping it orphans every cached page at once. */
export async function feedVersion(): Promise<string> {
  return (await cacheGet(FEED_VERSION_KEY)) ?? "0";
}
export async function bumpFeedVersion(): Promise<void> {
  try {
    if (!(await usable())) return;
    await redis.incr(FEED_VERSION_KEY);
  } catch {
    /* cache is best-effort; TTL bounds staleness */
  }
}
