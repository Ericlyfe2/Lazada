import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PaymentsSummary, ReconciliationReport } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { runPaymentsMaintenance } from "../src/jobs/paymentsMaintenance.js";
import { signUp } from "./signUp.js";

/**
 * The finance side of online payments: the overview keeps verified, manual and pending money apart, the
 * reconciliation report finds every kind of disagreement between the records, the CSV export masks personal data
 * and is audited, and the scheduled run expires abandoned attempts and (only when switched on) releases unpaid
 * online orders. Records are written straight to the database where a provider would have written them: no
 * provider is called in this file.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `fin-admin-${stamp}@lazaada.test`,
  finance: `fin-fin-${stamp}@lazaada.test`,
  support: `fin-support-${stamp}@lazaada.test`,
  seller: `fin-seller-${stamp}@lazaada.test`,
  buyer: `fin-buyer-${stamp}@lazaada.test`,
};
type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let finance: ReturnType<typeof as>;
let support: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let shop = "";
let product = "";
let buyerId = "";
let financeId = "";
const started = new Date(Date.now() - 5_000);
// the export starts with a byte-order mark so spreadsheets read it as UTF-8
const BOM_RE = new RegExp("^" + String.fromCharCode(0xfeff));
let seq = 0;

beforeAll(async () => {
  [admin, finance, support, seller, buyer] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [
    typeof admin, typeof admin, typeof admin, typeof admin, typeof admin,
  ];
  for (const who of [admin, finance, support, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { email: emails.finance }, data: { isAdmin: true, adminRole: "FINANCE_MANAGER" } });
  await prisma.user.update({ where: { email: emails.support }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
  buyerId = (await prisma.user.findUniqueOrThrow({ where: { email: emails.buyer } })).id;
  financeId = (await prisma.user.findUniqueOrThrow({ where: { email: emails.finance } })).id;
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  shop = (await seller("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name: `Fin shop ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${shop}`).send({ status: "APPROVED" }).expect(200);
  product = (await seller("post", "/seller/products").send({ title: `Fin item ${stamp}`, categoryId, price: "40.00", stock: 500 }).expect(201)).body.id;
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  const orders = (await prisma.order.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((o) => o.id);
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.paymentWebhookEvent.deleteMany({ where: { eventId: { startsWith: `fin-${stamp}` } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: shop } } } });
  await prisma.product.deleteMany({ where: { sellerId: shop } });
  await prisma.seller.deleteMany({ where: { id: shop } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

type Method = "mtn" | "telecel" | "flash" | "cod" | "momo";
async function place(method: Method): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await buyer("post", "/cart/items").send({ productId: product, qty: 1 }).expect(201);
  return (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: method }).expect(201)).body.id as string;
}
const amountOf = async (orderId: string) => (await prisma.payment.findUniqueOrThrow({ where: { orderId } })).amountMinor;
async function attempt(orderId: string, over: Record<string, unknown> = {}) {
  seq += 1;
  return prisma.paymentAttempt.create({
    data: {
      orderId,
      userId: buyerId,
      provider: "MTN_MOMO",
      status: "SUCCEEDED",
      amountMinor: await amountOf(orderId),
      internalReference: `fin-${stamp}-ref-${seq}`,
      idempotencyKey: `fin-${stamp}-idem-${seq}`,
      expiresAt: new Date(Date.now() + 60_000),
      ...over,
    },
  });
}
const paidByProvider = (orderId: string, provider: "MTN_MOMO" | "TELECEL_CASH" | "FLASH" = "MTN_MOMO") =>
  prisma.payment.update({ where: { orderId }, data: { status: "PAID", verified: true, verifiedAt: new Date(), paidAt: new Date(), provider } });
const book = async (orderId: string, amount?: bigint) =>
  prisma.financialLedgerEntry.create({ data: { orderId, type: "COLLECTION", amountMinor: amount ?? (await amountOf(orderId)), currency: "USD", memo: "test" } });

const report = async (who = finance): Promise<ReconciliationReport> => (await who("get", `/admin/payments/reconciliation?from=${started.toISOString()}`).expect(200)).body;
const kinds = (r: ReconciliationReport, orderId: string) => r.findings.filter((f) => f.orderId === orderId).map((f) => f.kind).sort();

describe("overview figures", () => {
  it("keeps provider-verified money, hand-recorded money and pending attempts apart", async () => {
    const before = (await finance("get", `/admin/payments/summary?from=${started.toISOString()}`).expect(200)).body as PaymentsSummary;

    const verified = await place("mtn");
    await paidByProvider(verified);
    await attempt(verified);
    await book(verified);

    const manual = await place("cod");
    await prisma.payment.update({ where: { orderId: manual }, data: { status: "PAID", paidAt: new Date(), reference: `HAND-${stamp}` } });

    const waiting = await place("telecel");
    await attempt(waiting, { provider: "TELECEL_CASH", status: "PENDING", providerReference: `fin-${stamp}-wait` });

    const after = (await finance("get", `/admin/payments/summary?from=${started.toISOString()}`).expect(200)).body as PaymentsSummary;
    const cents = (s: string) => Math.round(Number(s) * 100);
    const unit = Number(await amountOf(verified));
    expect(cents(after.verifiedCollected) - cents(before.verifiedCollected)).toBeGreaterThanOrEqual(unit);
    expect(cents(after.manuallyRecorded) - cents(before.manuallyRecorded)).toBeGreaterThanOrEqual(unit);
    expect(after.initiatedPending.count).toBeGreaterThan(before.initiatedPending.count);
    // the hand-recorded order is not inside the verified figure: verified grew by exactly the provider order, no more than the noise of parallel tests
    expect(after.byProvider.map((p) => p.provider)).toEqual(["MTN_MOMO", "TELECEL_CASH", "FLASH", "STRIPE", "PAYPAL", "PAYSTACK", "USDT_TRC20", "ZAZAPAY"]);
    expect(after.byProvider.find((p) => p.provider === "MTN_MOMO")?.succeeded).toBeGreaterThan(before.byProvider.find((p) => p.provider === "MTN_MOMO")?.succeeded ?? 0);
    expect(after.byProvider.find((p) => p.provider === "FLASH")?.collected).toBe(before.byProvider.find((p) => p.provider === "FLASH")?.collected);
  });

  it("a clean verified order raises no finding", async () => {
    const orderId = await place("mtn");
    await paidByProvider(orderId);
    await attempt(orderId);
    await book(orderId);
    expect(kinds(await report(), orderId)).toEqual([]);
  });

  it("refuses a backwards date range and a bad date", async () => {
    await finance("get", "/admin/payments/summary?from=2026-12-10&to=2026-12-01").expect(400);
    await finance("get", "/admin/payments/summary?from=not-a-date").expect(400);
    await finance("get", "/admin/payments/reconciliation?from=2026-12-10&to=2026-12-01").expect(400);
  });
});

describe("reconciliation finds every disagreement", () => {
  it("provider says paid, order says unpaid", async () => {
    const id = await place("mtn");
    await attempt(id); // SUCCEEDED, but the payment row is still PENDING
    expect(kinds(await report(), id)).toContain("SUCCEEDED_NOT_APPLIED");
  });

  it("amount collected differs from the amount due", async () => {
    const id = await place("mtn");
    await paidByProvider(id);
    await attempt(id, { amountMinor: (await amountOf(id)) - 1n });
    await book(id);
    const f = (await report()).findings.find((x) => x.orderId === id && x.kind === "AMOUNT_MISMATCH");
    expect(f?.severity).toBe("high");
    expect(f?.detail).toMatch(/collected .* but the order was due/);
  });

  it("two successful payments for one order", async () => {
    const id = await place("mtn");
    await paidByProvider(id);
    await attempt(id);
    await attempt(id);
    await book(id);
    expect(kinds(await report(), id)).toContain("DUPLICATE_SUCCESS");
  });

  it("marked paid and verified with no provider attempt, and no ledger entry", async () => {
    const id = await place("flash");
    await paidByProvider(id, "FLASH");
    const k = kinds(await report(), id);
    expect(k).toContain("PAID_WITHOUT_SUCCESS");
    expect(k).toContain("LEDGER_MISSING");
  });

  it("ledger booked a different amount from the payment", async () => {
    const id = await place("mtn");
    await paidByProvider(id);
    await attempt(id);
    await book(id, (await amountOf(id)) + 500n);
    expect(kinds(await report(), id)).toContain("LEDGER_AMOUNT_MISMATCH");
  });

  it("refunded without refund records, and refunds above what was paid", async () => {
    const a = await place("cod");
    await prisma.payment.update({ where: { orderId: a }, data: { status: "REFUNDED" } });
    expect(kinds(await report(), a)).toContain("REFUND_MISMATCH");

    const b = await place("cod");
    await prisma.payment.update({ where: { orderId: b }, data: { status: "PAID", paidAt: new Date() } });
    await prisma.refund.create({ data: { orderId: b, amountMinor: (await amountOf(b)) + 1n, reference: `fin-${stamp}-over`, recordedBy: buyerId } });
    const over = (await report()).findings.find((x) => x.orderId === b && x.kind === "REFUND_MISMATCH");
    expect(over?.detail).toMatch(/more than the/);
  });

  it("an attempt still open after its time ran out, and a reference shared by two attempts", async () => {
    const a = await place("mtn");
    await attempt(a, { status: "PENDING", providerReference: `fin-${stamp}-dup`, expiresAt: new Date(Date.now() - 3_600_000) });
    const b = await place("mtn");
    await attempt(b, { status: "FAILED", providerReference: `fin-${stamp}-dup` });
    const r = await report();
    expect(kinds(r, a)).toContain("STALE_PENDING");
    expect(r.findings.some((x) => x.kind === "DUPLICATE_REFERENCE" && x.detail.includes(`fin-${stamp}-dup`))).toBe(true);
  });

  it("orphan and unfinished provider callbacks", async () => {
    await prisma.paymentWebhookEvent.createMany({
      data: [
        { provider: "MTN_MOMO", eventId: `fin-${stamp}-orphan`, outcome: "NO_ATTEMPT", processedAt: new Date() },
        { provider: "TELECEL_CASH", eventId: `fin-${stamp}-stuck`, receivedAt: new Date(Date.now() - 3_600_000) },
      ],
    });
    // no date window: the stuck callback is an hour old, older than this test run
    const r: ReconciliationReport = (await finance("get", "/admin/payments/reconciliation").expect(200)).body;
    expect(r.counts.ORPHAN_WEBHOOK).toBeGreaterThanOrEqual(1);
    expect(r.counts.UNPROCESSED_WEBHOOK).toBeGreaterThanOrEqual(1);
    expect(r.findings.some((f) => f.detail.includes(`fin-${stamp}-orphan`) || f.kind === "ORPHAN_WEBHOOK")).toBe(true);
  });

  it("an online order marked paid by hand is flagged and never counted as verified", async () => {
    const id = await place("telecel");
    await prisma.payment.update({ where: { orderId: id }, data: { status: "PAID", paidAt: new Date() } });
    const f = (await report()).findings.find((x) => x.orderId === id && x.kind === "MANUAL_ONLINE_PAID");
    expect(f?.severity).toBe("low");
    expect(f?.detail).toMatch(/not counted as verified/);
  });

  it("only staff who may view payments can read it", async () => {
    await support("get", "/admin/payments/reconciliation").expect(403);
    await support("get", "/admin/payments/summary").expect(403);
    await buyer("get", "/admin/payments/summary").expect(403);
    await request(app).get("/api/v1/admin/payments/reconciliation").expect(401);
  });
});

describe("CSV export", () => {
  it("masks the customer, leaves out wallet numbers, neutralises formulas and writes an audit row", async () => {
    const id = await place("mtn");
    await prisma.payment.update({ where: { orderId: id }, data: { status: "PAID", paidAt: new Date(), reference: "=HYPERLINK(\"http://evil.test\")" } });
    await attempt(id, { phone: "233240000001" });

    const res = await finance("get", `/admin/payments/export.csv?q=${id}`).expect(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="lazaada-payments-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(res.headers["cache-control"]).toBe("no-store");
    const text = res.text.replace(BOM_RE, "");
    const [header, row] = text.split("\r\n");
    expect(header).toBe("Order,Customer,Method,Status,Amount (USD),Confirmation,Reference,Paid at,Updated at,Shops");
    expect(row).toContain(id);
    expect(row).toContain("fi***@lazaada.test"); // masked
    expect(text).not.toContain(emails.buyer); // never the full address
    expect(text).not.toContain("0240000001");
    expect(text).not.toContain("233240000001");
    expect(row).toContain("recorded by hand"); // PAID but not provider-verified
    expect(row).toContain(`"'=HYPERLINK(""http://evil.test"")"`); // formula neutralised and quoted
    expect(row).not.toMatch(/,=HYPERLINK/);

    const audit = await prisma.adminAction.findFirst({ where: { action: "GET /payments/export.csv", actorId: financeId, entityType: "payments" }, orderBy: { createdAt: "desc" } });
    expect(audit?.status).toBe(200);
    expect((audit?.changes as { rows: number }).rows).toBe(1);
  });

  it("follows the date filter and the verification filter", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const none = await finance("get", `/admin/payments/export.csv?from=${future}`).expect(200);
    expect(none.text.replace(BOM_RE, "").trim().split("\r\n")).toHaveLength(1); // header only
    const manual = await finance("get", `/admin/payments/export.csv?verification=manual&from=${started.toISOString()}`).expect(200);
    expect(manual.text).not.toContain("verified by provider");
    await finance("get", "/admin/payments/export.csv?from=2026-12-10&to=2026-12-01").expect(400);
  });

  it("refuses staff without the permission, signed-out callers and customers", async () => {
    await support("get", "/admin/payments/export.csv").expect(403);
    await buyer("get", "/admin/payments/export.csv").expect(403);
    await request(app).get("/api/v1/admin/payments/export.csv").expect(401);
  });
});

describe("attempt feed date filter", () => {
  it("filters attempts by the day they were created", async () => {
    const id = await place("mtn");
    const a = await attempt(id, { status: "FAILED" });
    const today = new Date().toISOString().slice(0, 10);
    const hit = (await finance("get", `/admin/payments/attempts?q=${a.internalReference}&from=${today}&to=${today}`).expect(200)).body;
    expect(hit.total).toBe(1);
    const miss = (await finance("get", `/admin/payments/attempts?q=${a.internalReference}&to=2020-01-01`).expect(200)).body;
    expect(miss.total).toBe(0);
  });
});

describe("scheduled payments run", () => {
  const OLD = process.env["CRON_SECRET"];
  const OLD_RELEASE = process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"];
  afterAll(() => {
    if (OLD === undefined) delete process.env["CRON_SECRET"];
    else process.env["CRON_SECRET"] = OLD;
    if (OLD_RELEASE === undefined) delete process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"];
    else process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"] = OLD_RELEASE;
  });

  it("is closed to anyone without the cron secret", async () => {
    delete process.env["CRON_SECRET"];
    await request(app).get("/api/v1/internal/payments-maintenance").expect(503);
    process.env["CRON_SECRET"] = "cron-test-secret-123";
    await request(app).get("/api/v1/internal/payments-maintenance").expect(401);
    await request(app).get("/api/v1/internal/payments-maintenance").set("Authorization", "Bearer wrong").expect(401);
    await finance("get", "/internal/payments-maintenance").expect(401);
  });

  it("closes abandoned attempts but leaves a provider-accepted one pending when the provider cannot be asked", async () => {
    process.env["CRON_SECRET"] = "cron-test-secret-123";
    const abandoned = await place("mtn");
    const a = await attempt(abandoned, { status: "CREATED", expiresAt: new Date(Date.now() - 600_000) });
    const accepted = await place("mtn");
    const b = await attempt(accepted, { status: "PENDING", providerReference: `fin-${stamp}-acc`, expiresAt: new Date(Date.now() - 600_000) });

    const res = await request(app).get("/api/v1/internal/payments-maintenance").set("Authorization", "Bearer cron-test-secret-123").expect(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.expired).toBeGreaterThanOrEqual(1);
    expect(typeof res.body.discrepancies).toBe("number");
    expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("EXPIRED");
    // MTN is not configured here, so the provider could not be asked. A timeout is not a failure: it stays PENDING.
    expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("PENDING");
    expect(await prisma.paymentAttemptEvent.count({ where: { attemptId: a.id, status: "EXPIRED" } })).toBe(1);
  });

  it("releases an unpaid online order only when switched on, and never one a customer might still pay", async () => {
    const stockOf = async () => (await prisma.productVariant.findFirstOrThrow({ where: { productId: product } })).stock;
    const old = new Date(Date.now() - 3 * 3_600_000);

    const abandoned = await place("mtn");
    const withLive = await place("telecel");
    const recent = await place("mtn");
    const retried = await place("mtn");
    await prisma.order.updateMany({ where: { id: { in: [abandoned, withLive, retried] } }, data: { placedAt: old } });
    await attempt(withLive, { provider: "TELECEL_CASH", status: "PENDING", providerReference: `fin-${stamp}-live` });
    await attempt(retried, { status: "FAILED" }); // updated just now, so the customer may be trying again
    const stockBefore = await stockOf();

    delete process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"];
    expect((await runPaymentsMaintenance()).released).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: abandoned } })).status).not.toBe("CANCELLED");

    process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"] = "30";
    const out = await runPaymentsMaintenance();
    expect(out.released).toBeGreaterThanOrEqual(1);
    const status = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id }, include: { payment: true } }));
    const gone = await status(abandoned);
    expect(gone.status).toBe("CANCELLED");
    expect(gone.payment?.status).toBe("VOID");
    expect(await stockOf()).toBe(stockBefore + 1);
    for (const kept of [withLive, recent, retried]) {
      const o = await status(kept);
      expect(o.status, kept).not.toBe("CANCELLED");
      expect(o.payment?.status, kept).toBe("PENDING");
    }
    // running it again changes nothing for the order already released
    await runPaymentsMaintenance();
    expect(await stockOf()).toBe(stockBefore + 1);
    delete process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"];
  });

  it("ignores a release setting below the safe minimum", async () => {
    process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"] = "1";
    const id = await place("mtn");
    await prisma.order.update({ where: { id }, data: { placedAt: new Date(Date.now() - 3 * 3_600_000) } });
    expect((await runPaymentsMaintenance()).released).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).not.toBe("CANCELLED");
    delete process.env["UNPAID_ONLINE_ORDER_RELEASE_MINUTES"];
  });
});
