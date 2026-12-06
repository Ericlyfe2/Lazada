import { Redis } from "ioredis";
import { env } from "../config/env.js";

export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });
redis.on("error", () => undefined); // Redis is an optimisation: callers fall back to Postgres.
let started = false;
export function startRedis(): void {
  if (!started) {
    started = true;
    redis.connect().catch(() => undefined);
  }
}

export async function cacheGet(key: string): Promise<string | null> {
  try {
    startRedis();
    return await redis.get(key);
  } catch {
    return null;
  }
}
export async function cacheSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  try {
    startRedis();
    await redis.set(key, value, "EX", ttlSeconds);
  } catch {
    /* ignore */
  }
}
export async function cacheDel(key: string): Promise<void> {
  try {
    startRedis();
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
    startRedis();
    await redis.incr(FEED_VERSION_KEY);
  } catch {
    /* cache is best-effort; TTL bounds staleness */
  }
}
