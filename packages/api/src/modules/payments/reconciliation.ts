import { Prisma } from "@prisma/client";
import {
  PAYMENT_PROVIDERS,
  PROVIDER_LABELS,
  RECONCILIATION_KINDS,
  type PaymentsSummary,
  type ReconciliationFinding,
  type ReconciliationKind,
  type ReconciliationReport,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { dec } from "../catalog/products.js";

/** At most this many rows per kind, so one bad day cannot make the report unbounded. */
export const PER_KIND_CAP = 200;
const STALE_GRACE_MINUTES = 5;
const WEBHOOK_GRACE_MINUTES = 10;

export interface Window {
  from?: Date | undefined;
  to?: Date | undefined;
}

/** `AND col >= from AND col <= to`, or nothing when the window is open. Only dates are ever bound as parameters. */
function within(column: Prisma.Sql, w: Window): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (w.from) parts.push(Prisma.sql`AND ${column} >= ${w.from}`);
  if (w.to) parts.push(Prisma.sql`AND ${column} <= ${w.to}`);
  return parts.length ? Prisma.join(parts, " ") : Prisma.empty;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
/** Postgres returns SUM(bigint) as numeric, which Prisma hands back as a Decimal object, so read it through its text form. */
const big = (v: unknown): bigint | null => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return Number.isInteger(v) ? BigInt(v) : null;
  if (v !== null && typeof v === "object" && "toFixed" in v && typeof v.toFixed === "function") {
    const text = (v as { toFixed: (digits: number) => string }).toFixed(0);
    return /^-?\d+$/.test(text) ? BigInt(text) : null;
  }
  return null;
};
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : null);
const money = (v: unknown): string | null => {
  const b = big(v);
  return b === null ? null : dec(b);
};
const cap = Prisma.raw(String(PER_KIND_CAP));
/** Every method a provider collects online. */
const ONLINE = Prisma.join([...PAYMENT_PROVIDERS]);

/**
 * Compares the payment, attempt, webhook, ledger and refund records with each other and lists every place they
 * disagree. Nothing here changes data: it only reads. Amounts are integer pesewas end to end.
 */
export async function buildReconciliationReport(w: Window = {}): Promise<ReconciliationReport> {
  const found: ReconciliationFinding[] = [];
  const counts = Object.fromEntries(RECONCILIATION_KINDS.map((k) => [k, 0])) as Record<ReconciliationKind, number>;
  let truncated = false;
  // a short grace period, so an attempt or callback that is only seconds late is not reported
  const staleBefore = new Date(Date.now() - STALE_GRACE_MINUTES * 60_000);
  const webhookBefore = new Date(Date.now() - WEBHOOK_GRACE_MINUTES * 60_000);

  const add =(kind: ReconciliationKind, severity: ReconciliationFinding["severity"], rows: Row[], map: (r: Row) => Omit<ReconciliationFinding, "kind" | "severity">): void => {
    if (rows.length >= PER_KIND_CAP) truncated = true;
    counts[kind] = rows.length;
    for (const r of rows) found.push({ kind, severity, ...map(r) });
  };

  const [
    succeededNotApplied, paidWithoutSuccess, amountMismatch, duplicateSuccess, duplicateReference, stalePending,
    unprocessedWebhook, orphanWebhook, ledgerMissing, ledgerMismatch, refundMismatch, manualOnline, needsReview,
  ] = await Promise.all([
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT a.id, a.order_id, a.amount_minor, p.status::text AS pay_status, a.verified_at AS at
      FROM payment_attempts a JOIN payments p ON p.order_id = a.order_id
      WHERE a.status = 'SUCCEEDED'
        AND (p.status NOT IN ('PAID','REFUNDED') OR (p.status = 'PAID' AND p.verified = false))
        ${within(Prisma.sql`a.created_at`, w)}
      ORDER BY a.created_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.order_id, p.amount_minor, p.paid_at AS at
      FROM payments p
      WHERE p.method::text IN (${ONLINE}) AND p.status = 'PAID' AND p.verified = true
        AND NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.order_id = p.order_id AND a.status = 'SUCCEEDED')
        ${within(Prisma.sql`p.updated_at`, w)}
      ORDER BY p.updated_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT a.id, a.order_id, a.amount_minor, p.amount_minor AS due, a.verified_at AS at
      FROM payment_attempts a JOIN payments p ON p.order_id = a.order_id
      WHERE a.status = 'SUCCEEDED' AND a.amount_minor <> p.amount_minor
        ${within(Prisma.sql`a.created_at`, w)}
      ORDER BY a.created_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT a.order_id, COUNT(*)::int AS n, SUM(a.amount_minor) AS total, MAX(a.created_at) AS at
      FROM payment_attempts a
      WHERE a.status = 'SUCCEEDED' ${within(Prisma.sql`a.created_at`, w)}
      GROUP BY a.order_id HAVING COUNT(*) > 1
      ORDER BY MAX(a.created_at) DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT a.provider::text AS provider, a.provider_reference AS reference, COUNT(*)::int AS n, MIN(a.order_id) AS order_id, MAX(a.created_at) AS at
      FROM payment_attempts a
      WHERE a.provider_reference IS NOT NULL ${within(Prisma.sql`a.created_at`, w)}
      GROUP BY a.provider, a.provider_reference HAVING COUNT(*) > 1
      ORDER BY MAX(a.created_at) DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT a.id, a.order_id, a.amount_minor, a.status::text AS status, a.expires_at AS at
      FROM payment_attempts a
      WHERE a.status IN ('CREATED','REQUIRES_ACTION','PENDING')
        AND a.expires_at < ${staleBefore}
        ${within(Prisma.sql`a.created_at`, w)}
      ORDER BY a.expires_at ASC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT e.id, e.provider::text AS provider, e.received_at AS at
      FROM payment_webhook_events e
      WHERE e.processed_at IS NULL AND e.received_at < ${webhookBefore}
        ${within(Prisma.sql`e.received_at`, w)}
      ORDER BY e.received_at ASC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT e.id, e.provider::text AS provider, e.received_at AS at
      FROM payment_webhook_events e
      WHERE e.outcome = 'NO_ATTEMPT' ${within(Prisma.sql`e.received_at`, w)}
      ORDER BY e.received_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.order_id, p.amount_minor, p.verified_at AS at
      FROM payments p
      WHERE p.method::text IN (${ONLINE}) AND p.status IN ('PAID','REFUNDED') AND p.verified = true
        AND NOT EXISTS (SELECT 1 FROM financial_ledger_entries l WHERE l.order_id = p.order_id AND l.type = 'COLLECTION')
        ${within(Prisma.sql`p.updated_at`, w)}
      ORDER BY p.updated_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.order_id, p.amount_minor, SUM(l.amount_minor) AS booked, MAX(l.created_at) AS at
      FROM payments p JOIN financial_ledger_entries l ON l.order_id = p.order_id AND l.type = 'COLLECTION'
      WHERE p.status IN ('PAID','REFUNDED') ${within(Prisma.sql`p.updated_at`, w)}
      GROUP BY p.order_id, p.amount_minor HAVING SUM(l.amount_minor) <> p.amount_minor
      ORDER BY MAX(l.created_at) DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.order_id, p.amount_minor, p.status::text AS status, COALESCE(SUM(r.amount_minor), 0) AS refunded, p.updated_at AS at
      FROM payments p LEFT JOIN refunds r ON r.order_id = p.order_id
      WHERE true ${within(Prisma.sql`p.updated_at`, w)}
      GROUP BY p.order_id, p.amount_minor, p.status, p.updated_at
      HAVING COALESCE(SUM(r.amount_minor), 0) > p.amount_minor
          OR (p.status = 'REFUNDED' AND COALESCE(SUM(r.amount_minor), 0) <> p.amount_minor)
      ORDER BY p.updated_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.order_id, p.amount_minor, p.paid_at AS at
      FROM payments p
      WHERE p.method::text IN (${ONLINE}) AND p.status = 'PAID' AND p.verified = false
        ${within(Prisma.sql`p.updated_at`, w)}
      ORDER BY p.updated_at DESC LIMIT ${cap}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT a.id, a.order_id, a.amount_minor, a.provider::text AS provider, a.updated_at AS at
      FROM payment_attempts a
      WHERE a.status = 'UNDER_REVIEW' ${within(Prisma.sql`a.created_at`, w)}
      ORDER BY a.updated_at DESC LIMIT ${cap}`),
  ]);

  add("SUCCEEDED_NOT_APPLIED", "high", succeededNotApplied, (r) => ({
    orderId: str(r["order_id"]), attemptId: str(r["id"]), amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: `The provider confirmed this payment but the order payment is ${str(r["pay_status"]) ?? "not paid"}. Reconcile the attempt.`,
  }));
  add("PAID_WITHOUT_SUCCESS", "high", paidWithoutSuccess, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: "The order is marked paid and verified, but no successful provider attempt exists for it.",
  }));
  add("AMOUNT_MISMATCH", "high", amountMismatch, (r) => ({
    orderId: str(r["order_id"]), attemptId: str(r["id"]), amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: `The provider collected ${money(r["amount_minor"])} but the order was due ${money(r["due"])}.`,
  }));
  add("NEEDS_REVIEW", "high", needsReview, (r) => ({
    orderId: str(r["order_id"]), attemptId: str(r["id"]), amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: `${str(r["provider"]) ?? "The provider"} took money that was not applied to the order (it came late, or the amount was different). Check it with the provider, then reconcile the attempt or refund the customer.`,
  }));
  add("DUPLICATE_SUCCESS", "high", duplicateSuccess, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: money(r["total"]), at: iso(r["at"]),
    detail: `${String(r["n"])} successful payments exist for one order. The customer may have paid twice; check for a refund.`,
  }));
  add("DUPLICATE_REFERENCE", "high", duplicateReference, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: null, at: iso(r["at"]),
    detail: `${String(r["n"])} attempts share the ${str(r["provider"]) ?? "provider"} reference ${str(r["reference"]) ?? ""}.`,
  }));
  add("STALE_PENDING", "medium", stalePending, (r) => ({
    orderId: str(r["order_id"]), attemptId: str(r["id"]), amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: `An attempt is still ${str(r["status"]) ?? "open"} after its time ran out. The provider callback may be late or missing.`,
  }));
  add("UNPROCESSED_WEBHOOK", "medium", unprocessedWebhook, (r) => ({
    orderId: null, attemptId: null, amount: null, at: iso(r["at"]),
    detail: `A ${str(r["provider"]) ?? "provider"} callback (${str(r["id"]) ?? ""}) was received but never finished processing.`,
  }));
  add("ORPHAN_WEBHOOK", "medium", orphanWebhook, (r) => ({
    orderId: null, attemptId: null, amount: null, at: iso(r["at"]),
    detail: `A ${str(r["provider"]) ?? "provider"} callback (${str(r["id"]) ?? ""}) matched no payment attempt.`,
  }));
  add("LEDGER_MISSING", "high", ledgerMissing, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: "A verified online payment has no collection entry in the ledger.",
  }));
  add("LEDGER_AMOUNT_MISMATCH", "high", ledgerMismatch, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: `The ledger booked ${money(r["booked"])} as collected but the payment is ${money(r["amount_minor"])}.`,
  }));
  add("REFUND_MISMATCH", "high", refundMismatch, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: money(r["refunded"]), at: iso(r["at"]),
    detail:
      (big(r["refunded"]) ?? 0n) > (big(r["amount_minor"]) ?? 0n)
        ? `Refund records total ${money(r["refunded"])}, more than the ${money(r["amount_minor"])} that was paid.`
        : `The payment is marked refunded but refund records total ${money(r["refunded"])} of ${money(r["amount_minor"])}.`,
  }));
  add("MANUAL_ONLINE_PAID", "low", manualOnline, (r) => ({
    orderId: str(r["order_id"]), attemptId: null, amount: money(r["amount_minor"]), at: iso(r["at"]),
    detail: "An online-method order was marked paid by hand, not by the provider. It is not counted as verified money.",
  }));

  return {
    generatedAt: new Date().toISOString(),
    from: w.from?.toISOString() ?? null,
    to: w.to?.toISOString() ?? null,
    counts,
    total: found.length,
    findings: found,
    truncated,
  };
}

const num = (v: unknown): number => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : 0);

/** The figures behind the Payments & Finance overview. Verified money, manual records and pending attempts stay separate. */
export async function buildPaymentsSummary(w: Window = {}): Promise<PaymentsSummary> {
  const [money_, providers, pending, refunds, report] = await Promise.all([
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT
        COALESCE(SUM(amount_minor) FILTER (WHERE status = 'PAID' AND verified = true), 0) AS verified,
        COALESCE(SUM(amount_minor) FILTER (WHERE status = 'PAID' AND verified = false), 0) AS manual,
        COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
        COUNT(*) FILTER (WHERE status = 'PAID')::int AS paid,
        COUNT(*) FILTER (WHERE status = 'REFUNDED')::int AS refunded,
        COUNT(*) FILTER (WHERE status = 'VOID')::int AS void
      FROM payments WHERE true ${within(Prisma.sql`updated_at`, w)}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT provider::text AS provider,
        COUNT(*)::int AS attempts,
        COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
        COUNT(*) FILTER (WHERE status IN ('FAILED','CANCELLED','REORGED'))::int AS failed,
        COUNT(*) FILTER (WHERE status = 'EXPIRED')::int AS expired,
        COUNT(*) FILTER (WHERE status IN ('CREATED','REQUIRES_ACTION','PENDING','UNDER_REVIEW'))::int AS pending,
        COALESCE(SUM(amount_minor) FILTER (WHERE status = 'SUCCEEDED'), 0) AS collected
      FROM payment_attempts WHERE true ${within(Prisma.sql`created_at`, w)}
      GROUP BY provider`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(amount_minor), 0) AS total
      FROM payment_attempts
      WHERE status IN ('CREATED','REQUIRES_ACTION','PENDING','UNDER_REVIEW') ${within(Prisma.sql`created_at`, w)}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT COALESCE(SUM(amount_minor), 0) AS total FROM refunds WHERE true ${within(Prisma.sql`created_at`, w)}`),
    buildReconciliationReport(w),
  ]);

  const m = money_[0] ?? {};
  const byProvider = PAYMENT_PROVIDERS.map((provider) => {
    const r = providers.find((p) => p["provider"] === provider) ?? {};
    return {
      provider,
      label: PROVIDER_LABELS[provider],
      attempts: num(r["attempts"]),
      succeeded: num(r["succeeded"]),
      failed: num(r["failed"]),
      expired: num(r["expired"]),
      pending: num(r["pending"]),
      collected: money(r["collected"]) ?? "0.00",
    };
  });

  return {
    from: w.from?.toISOString() ?? null,
    to: w.to?.toISOString() ?? null,
    verifiedCollected: money(m["verified"]) ?? "0.00",
    manuallyRecorded: money(m["manual"]) ?? "0.00",
    initiatedPending: { count: num(pending[0]?.["n"]), amount: money(pending[0]?.["total"]) ?? "0.00" },
    refunded: money(refunds[0]?.["total"]) ?? "0.00",
    payments: { pending: num(m["pending"]), paid: num(m["paid"]), refunded: num(m["refunded"]), void: num(m["void"]) },
    byProvider,
    discrepancies: report.total,
  };
}
