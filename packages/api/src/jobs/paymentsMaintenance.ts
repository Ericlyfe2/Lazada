import { PAYMENT_PROVIDERS } from "@lazaada/shared";
import { prisma } from "../db/prisma.js";
import { releaseUnpaidOrder } from "../modules/orders/fulfilment.js";
import { expireStaleAttempts, reconcilePending, recoverMissedPayments } from "../modules/payments/service.js";
import { recoverDeposits } from "../modules/members/deposits.js";
import { buildReconciliationReport } from "../modules/payments/reconciliation.js";
import { checkNodeHealth, runScan } from "../modules/flashcoin/service.js";

export interface MaintenanceResult {
  reconciled: { checked: number; settled: number; failed: number };
  expired: number;
  /** Paystack and ZazaPay payments found by looking back that no callback had told us about. */
  recovered: number;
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
      method: { in: [...PAYMENT_PROVIDERS] },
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

/** The Paystack or ZazaPay look back. A failure is logged and never stops the rest of the run. */
async function recoverMissed(provider: "PAYSTACK" | "ZAZAPAY"): Promise<number> {
  try {
    const r = await recoverMissedPayments(provider);
    // `unknown`: paid under one of our references with no attempt here, which should be impossible. `complete`: there was more to read.
    if (r.recovered > 0 || r.unknown > 0 || !r.complete) console.warn(JSON.stringify({ event: `payments.missed_${provider.toLowerCase()}`, ...r }));
    return r.recovered;
  } catch (err) {
    console.warn(JSON.stringify({ event: `payments.${provider.toLowerCase()}_lookback_failed`, error: err instanceof Error ? err.message : "unknown" }));
    return 0;
  }
}

/** Crypto deposits to member wallets. Like the look back, a failure is logged and stops nothing else. */
async function checkDeposits(): Promise<void> {
  try {
    const r = await recoverDeposits();
    if (r.credited > 0 || r.unreadable > 0 || !r.complete) console.warn(JSON.stringify({ event: "wallet.deposits_checked", ...r }));
  } catch (err) {
    console.warn(JSON.stringify({ event: "wallet.deposits_check_failed", error: err instanceof Error ? err.message : "unknown" }));
  }
}

/**
 * Flashcoin node monitoring. Runs only when a node is configured, and can never fail the rest of the run: a
 * Flashcoin outage must not stop MTN MoMo or Telecel Cash reconciliation. It logs one structured line per problem
 * so a log alert can notify an operator; it does not retry in a loop (the next run is the retry).
 */
async function monitorFlashcoinNode(): Promise<void> {
  if (!process.env["FLASH_RPC_URL"]) return;
  try {
    const h = await checkNodeHealth("SCHEDULED");
    const bad = Object.entries(h.verdicts).filter(([, v]) => v.status !== "PASS").map(([k]) => k);
    if (bad.length > 0) console.warn(JSON.stringify({ event: "flashcoin.node_unhealthy", nodeReached: h.nodeReached, failing: bad, rpcError: h.rpc.errorKind ?? null }));
    if (h.nodeReached) {
      const scan = await runScan();
      if (scan && (scan.removed > 0 || scan.rewound)) console.warn(JSON.stringify({ event: "flashcoin.reorg_seen", removed: scan.removed, rewound: scan.rewound }));
    }
  } catch (err) {
    console.warn(JSON.stringify({ event: "flashcoin.monitor_failed", error: err instanceof Error ? err.name : "unknown" }));
  }
}

/**
 * The scheduled payments run: ask providers about attempts that ran out of time, close abandoned ones, optionally
 * release long-unpaid online orders, then compare all payment records. Discrepancies are written to the log as one
 * structured line (never customer or wallet details) so a log alert can page someone.
 */
export async function runPaymentsMaintenance(): Promise<MaintenanceResult> {
  const reconciled = await reconcilePending(50);
  const recovered = (await recoverMissed("PAYSTACK")) + (await recoverMissed("ZAZAPAY"));
  await checkDeposits();
  const expired = await expireStaleAttempts(100);
  const released = await releaseStale();
  await monitorFlashcoinNode();
  const report = await buildReconciliationReport();
  const counts = Object.fromEntries(Object.entries(report.counts).filter(([, n]) => n > 0));
  const high = report.findings.filter((f) => f.severity === "high").length;
  if (report.total > 0) {
    console.warn(JSON.stringify({ event: "payments.discrepancies", level: high > 0 ? "high" : "medium", total: report.total, high, counts }));
  }
  console.info(JSON.stringify({ event: "payments.maintenance", reconciled, expired, recovered, released, discrepancies: report.total }));
  return { reconciled, expired, recovered, released, discrepancies: report.total, counts };
}
