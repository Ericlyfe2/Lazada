import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { DEFAULT_RULE, type PricingRule } from "./pricing.js";

/** Global sourcing controls. Per-supplier overrides live in `supplier.settings` and win over these. */
/** A margin rule for one category (slug), brand (name) or product (the last part of its web address). */
export interface ScopedRule {
  scope: "category" | "brand" | "product";
  key: string;
  rule: Partial<Pick<PricingRule, "markupBps" | "fixedMarkupMinor" | "minProfitMinor" | "minMarginBps">>;
}

export interface SourcingSettings {
  /** Emergency stop: no discovery, import or stock sync runs anywhere while true. */
  importsPaused: boolean;
  /** Let a verified supplier's new products be imported automatically (as drafts unless the supplier is also auto-publish). */
  autoImport: boolean;
  maxImportsPerRun: number;
  /** Supplier stock older than this is treated as unknown (nothing sellable). */
  stockFreshHours: number;
  /** Units held back from every supplier stock figure so a late update cannot oversell. */
  stockBuffer: number;
  /** A supplier price move of at least this many basis points is held for review instead of applied. */
  priceReviewBps: number;
  discoverIntervalHours: number;
  stockIntervalHours: number;
  /** How often placed supplier orders are asked for their status and tracking. */
  orderSyncIntervalHours: number;
  /** Copy imported products' pictures into Lazaada's own storage (when storage is set up). */
  mirrorImages: boolean;
  rule: PricingRule;
  scopedRules: ScopedRule[];
}

export const DEFAULT_SETTINGS: SourcingSettings = {
  importsPaused: false, autoImport: false, maxImportsPerRun: 25, stockFreshHours: 24, stockBuffer: 1, priceReviewBps: 2000,
  discoverIntervalHours: 24, stockIntervalHours: 6, orderSyncIntervalHours: 2, mirrorImages: true, rule: DEFAULT_RULE, scopedRules: [],
};

const KEY = "global";

export async function getSettings(): Promise<SourcingSettings> {
  const row = await prisma.sourcingSetting.findUnique({ where: { key: KEY } });
  const v = (row?.value ?? {}) as Partial<SourcingSettings>;
  return { ...DEFAULT_SETTINGS, ...v, rule: { ...DEFAULT_RULE, ...(v.rule ?? {}) } };
}

/** Drops keys whose value is undefined so a missing field can never overwrite a real setting. */
export function definedOnly<T extends object>(o: T | undefined): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

type Loose<T> = { [K in keyof T]?: T[K] | undefined };
export async function updateSettings(patch: Loose<Omit<SourcingSettings, "rule">> & { rule?: Loose<PricingRule> | undefined }): Promise<SourcingSettings> {
  const cur = await getSettings();
  const next: SourcingSettings = { ...cur, ...definedOnly(patch), rule: { ...cur.rule, ...definedOnly(patch.rule) } };
  await prisma.sourcingSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: next as unknown as Prisma.InputJsonValue }, update: { value: next as unknown as Prisma.InputJsonValue } });
  return next;
}

/** A sync interval for one supplier: its own setting when it has one, otherwise the global one. */
export function supplierInterval(settings: SourcingSettings, supplierSettings: unknown, key: "discoverIntervalHours" | "stockIntervalHours" | "orderSyncIntervalHours"): number {
  const own = (supplierSettings as Record<string, unknown> | null)?.[key];
  return typeof own === "number" && Number.isInteger(own) && own >= 1 ? own : settings[key];
}

/** The pricing rule for one supplier: the global rule with that supplier's own overrides on top. */
export function supplierRule(settings: SourcingSettings, supplierSettings: unknown): PricingRule {
  const own = (supplierSettings as { rule?: Partial<PricingRule> } | null)?.rule ?? {};
  return { ...settings.rule, ...definedOnly(own) };
}

/** The rule that prices one product: global, then supplier, category, brand and product, each overriding the last. */
export function ruleFor(settings: SourcingSettings, supplierSettings: unknown, product: { category: string; brand: string | null; slug?: string }): PricingRule {
  const keys = { category: product.category, brand: product.brand, product: product.slug ?? null };
  return (["category", "brand", "product"] as const).reduce<PricingRule>((rule, scope) => {
    const hit = settings.scopedRules.find((r) => r.scope === scope && r.key.toLowerCase() === keys[scope]?.toLowerCase());
    return hit ? { ...rule, ...definedOnly(hit.rule) } : rule;
  }, supplierRule(settings, supplierSettings));
}
