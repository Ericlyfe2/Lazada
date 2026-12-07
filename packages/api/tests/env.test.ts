import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Empty values stand for "not set": the .env file cannot fill them back in.
const optional = ["REDIS_URL", "JWT_SECRET", "FX_PROVIDER_URL", "FX_PROVIDER_KEY", "BASE_CURRENCY", "SUPPORTED_CURRENCIES"];

beforeAll(() => {
  vi.stubEnv("VERCEL", "1");
  for (const name of optional) vi.stubEnv(name, "");
  vi.resetModules();
});
afterAll(() => {
  vi.unstubAllEnvs();
});

describe("production settings", () => {
  it("only a database URL is required", async () => {
    const { env, envProblems } = await import("../src/config/env.js");
    expect(envProblems).toEqual([]);
    expect(env.BASE_CURRENCY).toBe("GHS");
    expect(env.SUPPORTED_CURRENCIES).toEqual(["GHS", "USD", "GBP"]);
    expect(env.REDIS_URL).toBeUndefined();
  });

  it("runs without Redis and without an FX provider", async () => {
    const { cacheGet, cacheSet, redis } = await import("../src/db/redis.js");
    await cacheSet("k", "v", 10);
    expect(await cacheGet("k")).toBeNull();
    expect(redis.status).toBe("wait"); // never tried to connect
    const { fetchProviderRates } = await import("../src/modules/currency/provider.js");
    expect(await fetchProviderRates()).toEqual({});
  });
});
