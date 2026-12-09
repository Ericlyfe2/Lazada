import { prisma } from "../db/prisma.js";
import { releaseUnpaidOrder } from "../modules/orders/fulfilment.js";
import { expireStaleAttempts, reconcilePending } from "../modules/payments/service.js";
import { buildReconciliationReport } from "../modules/payments/reconciliation.js";

export interface MaintenanceResult {
  reconciled: { checked: number; settled: number; failed: number };
  expired: number;
  released: number;
  discrepancies: number;
  counts: Record<string, number>;
}

/** Minutes an online order may sit unpaid before it is put back on sale. 0 (the default) turns the release off. */
export function releaseAfterMinutes(): number {
  const n = Number(process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"] ?? "0");
  return Number.isFinite(n) && n >= 30 && n <= 10_080 ? Math.floor(n) : 0;
}

async function releaseStale(): Promise<number> {
  const minutes = releaseAfterMinutes();
  if (minutes === 0) return 0;
  const cutoff = new Date(Date.now() - minutes * 60_000);
  const candidates = await prisma.payment.findMany({
    where: {
      status: "PENDING",
      method: { in: ["MTN_MOMO", "TELECEL_CASH", "FLASH"] },
      order: { placedAt: { lt: cutoff } },
      // a customer who tried recently may be trying again, so the newest attempt must also be old
      NOT: { order: { paymentAttempts: { some: { updatedAt: { gte: cutoff } } } } },
    },
    select: { orderId: true },
    take: 50,
  });
  let released = 0;
  for (const c of candidates) {
    try {
      if (await releaseUnpaidOrder(c.orderId)) released += 1;
    } catch (err) {
      console.warn(JSON.stringify({ event: "payments.release_failed", orderId: c.orderId, error: err instanceof Error ? err.message : "unknown" }));
    }
  }
  return released;
}

/**
 * The scheduled payments run: ask providers about attempts that ran out of time, close abandoned ones, optionally
 * release long-unpaid online orders, then compare all payment records. Discrepancies are written to the log as one
 * structured line (never customer or wallet details) so a log alert can page someone.
 */
export async function runPaymentsMaintenance(): Promise<MaintenanceResult> {
  const reconciled = await reconcilePending(50);
  const expired = await expireStaleAttempts(100);
  const released = await releaseStale();
  const report = await buildReconciliationReport();
  const counts = Object.fromEntries(Object.entries(report.counts).filter(([, n]) => n > 0));
  const high = report.findings.filter((f) => f.severity === "high").length;
  if (report.total > 0) {
    console.warn(JSON.stringify({ event: "payments.discrepancies", level: high > 0 ? "high" : "medium", total: report.total, high, counts }));
  }
  console.info(JSON.stringify({ event: "payments.maintenance", reconciled, expired, released, discrepancies: report.total }));
  return { reconciled, expired, released, discrepancies: report.total, counts };
}
