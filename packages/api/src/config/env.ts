import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { CURRENCY_CODES, type CurrencyCode } from "@lazaada/shared";

const envFile = [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")].find((p) => existsSync(p));
if (envFile) process.loadEnvFile(envFile);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  // Optional: without it nothing is cached and every read goes to Postgres.
  REDIS_URL: z.string().min(1).optional(),
  // Signs the guest-cart cookie. Derived from DATABASE_URL when unset (see load).
  JWT_SECRET: z.string().min(32).optional(),
  // Optional so the shop still serves if it is unset; sign-in then answers 503.
  NEON_AUTH_BASE_URL: z.string().url().optional(),
  // Optional: without it rates are only those set in the admin screen or the seed.
  FX_PROVIDER_URL: z.string().url().optional(),
  FX_PROVIDER_KEY: z.string().default(""),
  BASE_CURRENCY: z.literal("GHS").default("GHS"),
  SUPPORTED_CURRENCIES: z
    .string()
    .default("GHS,USD,GBP")
    .transform((s) => s.split(",").map((x) => x.trim()))
    .pipe(z.array(z.enum(CURRENCY_CODES)).min(1)),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
});

export type Env = Omit<z.infer<typeof schema>, "SUPPORTED_CURRENCIES" | "JWT_SECRET"> & {
  SUPPORTED_CURRENCIES: CurrencyCode[];
  JWT_SECRET: string;
};

/** Names of missing or invalid variables (never values). Non-empty only on Vercel; locally we exit. */
export let envProblems: string[] = [];

function load(): Env {
  // An empty value means "not set".
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "")));
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors;
    console.error("Invalid environment:", JSON.stringify(fields, null, 2));
    // A crash at import time gives Vercel only an opaque FUNCTION_INVOCATION_FAILED; keep serving a diagnostic instead.
    if (!process.env["VERCEL"]) process.exit(1);
    envProblems = Object.keys(fields);
    return {} as Env;
  }
  const { JWT_SECRET, DATABASE_URL } = parsed.data;
  return { ...parsed.data, JWT_SECRET: JWT_SECRET ?? createHash("sha256").update(`cookie:${DATABASE_URL}`).digest("hex") };
}

export const env: Env = load();
