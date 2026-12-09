/**
 * Browser-test fixtures for Admin > Sourcing: `tsx src/scripts/sourcingE2eSeed.ts seed <tag>` / `clean <tag>`.
 * It only runs against a local database. Every row it makes carries the tag, so `clean` removes exactly those rows.
 */
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { prisma } from "../db/prisma.js";
import { setCategoryMap } from "../modules/sourcing/categories.js";
import { setManualFx } from "../modules/sourcing/fx.js";
import { applyPricingAndStock, importProduct, ingestProduct } from "../modules/sourcing/importer.js";
import { updateSettings } from "../modules/sourcing/settings.js";
import { createSupplierOrders } from "../modules/sourcing/orders.js";
import { createSupplier, setVerification } from "../modules/sourcing/suppliers.js";
import type { SourceProduct } from "../modules/sourcing/types.js";

const [mode, tag, customerEmail] = [process.argv[2], process.argv[3], process.argv[4]];
const url = process.env["DATABASE_URL"] ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || process.env["NODE_ENV"] === "production") {
  console.error("Refusing to run: this script only works against a local database.");
  process.exit(2);
}
if (!tag || !/^[a-z0-9]{4,20}$/i.test(tag) || (mode !== "seed" && mode !== "clean")) {
  console.error("Usage: sourcingE2eSeed.ts seed|clean <tag>");
  process.exit(2);
}

const item = (n: string, over: Partial<SourceProduct> = {}): SourceProduct => ({
  externalId: `${tag}-${n}`, title: `${tag} ${n} Lantern`, description: "<p>Rechargeable lantern</p>", brand: "Glowco", barcode: `600${Math.abs([...n].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)).toString().padStart(10, "0").slice(0, 10)}`,
  categoryPath: "Gadgets > Lighting", currency: "USD", images: ["https://cdn.example.com/lantern.jpg"], attributes: {}, shipDaysMin: 9, shipDaysMax: 15,
  variants: [{ externalId: `${n}-a`, name: "Standard", attributes: {}, costMinor: 850n, stock: 40 }, { externalId: `${n}-b`, name: "Large", attributes: {}, costMinor: 1250n, stock: 12 }], ...over,
});

async function clean(): Promise<void> {
  const sups = await prisma.supplier.findMany({ where: { name: { startsWith: tag! } }, select: { id: true } });
  const ids = sups.map((s) => s.id);
  const sps = await prisma.supplierProduct.findMany({ where: { supplierId: { in: ids } }, select: { productId: true } });
  const orders = await prisma.supplierOrder.findMany({ where: { supplierId: { in: ids } }, select: { orderId: true } });
  await prisma.supplierOrder.deleteMany({ where: { supplierId: { in: ids } } });
  const orderIds = orders.map((o) => o.orderId);
  const orderRows = await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { userId: true } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.supplier.deleteMany({ where: { id: { in: ids } } });
  await prisma.product.deleteMany({ where: { id: { in: sps.map((s) => s.productId).filter((x): x is string => !!x) } } });
  // only fixture accounts go; a customer account passed in by the test is the test's to remove
  await prisma.user.deleteMany({ where: { id: { in: orderRows.map((o) => o.userId) }, email: { startsWith: tag! } } });
  await prisma.supplierFxRate.deleteMany({ where: { source: { startsWith: tag! } } });
}

async function seed(): Promise<void> {
  await clean();
  await updateSettings({ importsPaused: false }); // a fixture run must never inherit an emergency stop
  const cat = await prisma.category.findFirstOrThrow({ orderBy: { name: "asc" } });
  await setManualFx("USD", "15", `${tag} fixture rate`);
  const atlas = await createSupplier({ name: `${tag} Atlas Traders`, kind: "INTERNATIONAL", country: "CN", city: "Shenzhen", integration: "JSON_FEED", endpointUrl: "https://feeds.example.com/atlas.json", currencies: ["USD"] });
  await setVerification(atlas.id, "VERIFIED");
  await prisma.supplier.update({ where: { id: atlas.id }, data: { connection: "CONNECTED", settings: { currency: "USD", autoSync: false } } });
  const kumasi = await createSupplier({ name: `${tag} Kumasi Wholesale`, kind: "GHANAIAN", country: "GH", city: "Kumasi", integration: "MANUAL" });
  await setCategoryMap(atlas.id, "Gadgets > Lighting", cat.id);
  await setCategoryMap(kumasi.id, "Lighting", cat.id);

  const live = await ingestProduct(atlas, item("Live"), new Date(), null);
  await importProduct(live.supplierProductId!, { publish: true });
  await ingestProduct(atlas, item("Fresh"), new Date(), null);
  await ingestProduct(atlas, item("Unmapped", { categoryPath: "Mystery > Odd things" }), new Date(), null);
  const held = await ingestProduct(atlas, item("Held", { title: `${tag} Frostline Steel Flask`, brand: "Frostline", barcode: "7001234567890" }), new Date(), null);
  await importProduct(held.supplierProductId!, { publish: true });
  await prisma.supplierVariant.updateMany({ where: { supplierProductId: held.supplierProductId! }, data: { costMinor: 3000n } });
  await applyPricingAndStock(held.supplierProductId!);
  await ingestProduct(atlas, item("Bad", { images: [], variants: [] }), new Date(), null);
  const twin = await ingestProduct(kumasi, item("Live", { externalId: `${tag}-twin`, title: `${tag} Live Lantern (Kumasi)`, currency: "GHS", categoryPath: "Lighting", variants: [{ externalId: "t-a", name: "Standard", attributes: {}, costMinor: 16_000n, stock: 9 }, { externalId: "t-b", name: "Large", attributes: {}, costMinor: 21_000n, stock: 4 }] }), new Date(), null);
  await importProduct(twin.supplierProductId!, { publish: false });

  const now = new Date();
  await prisma.supplierSyncJob.create({ data: { supplierId: atlas.id, kind: "DISCOVER", status: "SUCCEEDED", done: 5, failed: 1, total: 6, startedAt: now, finishedAt: now } });
  await prisma.supplierSyncJob.create({ data: { supplierId: atlas.id, kind: "STOCK_SYNC", status: "FAILED", attempts: 3, error: "CJdropshipping is rate limiting requests", startedAt: now, finishedAt: now } });
  await prisma.supplierSyncEvent.create({ data: { supplierId: atlas.id, level: "WARN", kind: "FIXTURE", message: `${tag}: fixture warning for the log` } });

  const user = customerEmail ? await prisma.user.findUniqueOrThrow({ where: { email: customerEmail } }) : await prisma.user.create({ data: { email: `${tag}-buyer@lazaada.test`, firstName: "Fixture" } });
  const addr = await prisma.address.create({ data: { userId: user.id, name: "Ama Mensah", phone: "0240000000", line1: "12 Test Road", city: "Accra", region: "Greater Accra" } });
  const sp = await prisma.supplierProduct.findFirstOrThrow({ where: { supplierId: atlas.id, externalId: `${tag}-Live` } });
  const product = await prisma.product.findFirstOrThrow({ where: { id: sp.productId! }, include: { variants: true } });
  const order = await prisma.order.create({
    data: { userId: user.id, addressId: addr.id, status: "PROCESSING", subtotalMinor: 20_000n, shippingMinor: 0n, totalMinor: 20_000n, displayCurrency: "GHS", fxRateScaled: 100_000_000n,
      items: { create: [{ productId: product.id, titleSnapshot: product.title, qty: 1, unitPriceMinor: 20_000n, variantId: product.variants[0]!.id, sellerId: product.sellerId }] }, payment: { create: { method: "MOMO", status: "PAID", amountMinor: 20_000n } } },
  });
  await createSupplierOrders(order.id);
  // A second order whose parcel is already on its way, so the customer's tracking block and the admin parcel list have something to show.
  const parcelItem = await ingestProduct(kumasi, item("Parcel", { externalId: `${tag}-parcel`, title: `${tag} Parcel Lamp`, currency: "GHS", categoryPath: "Lighting", variants: [{ externalId: "p-a", name: "Standard", attributes: {}, costMinor: 20_000n, stock: 9 }] }), new Date(), null);
  await importProduct(parcelItem.supplierProductId!, { publish: false });
  const twinProduct = await prisma.product.findFirstOrThrow({ where: { id: (await prisma.supplierProduct.findUniqueOrThrow({ where: { id: parcelItem.supplierProductId! } })).productId! }, include: { variants: true } });
  const shipped = await prisma.order.create({
    data: { userId: user.id, addressId: addr.id, status: "SHIPPED", subtotalMinor: 30_000n, shippingMinor: 0n, totalMinor: 30_000n, displayCurrency: "GHS", fxRateScaled: 100_000_000n,
      items: { create: [{ productId: twinProduct.id, titleSnapshot: twinProduct.title, qty: 1, unitPriceMinor: 30_000n, variantId: twinProduct.variants[0]!.id, sellerId: twinProduct.sellerId }] }, payment: { create: { method: "MOMO", status: "PAID", amountMinor: 30_000n } } },
  });
  const made = await createSupplierOrders(shipped.id);
  if (made.length === 0) throw new Error("the second fixture order made no supplier order");
  await prisma.supplierOrder.update({ where: { id: made[0]!.id }, data: { status: "SHIPPED" } });
  await prisma.supplierShipment.create({ data: { supplierOrderId: made[0]!.id, trackingNumber: `${tag}-PARCEL-1`, carrier: "DHL Express", trackingUrl: "https://tracking.example.com/p1", status: "IN_TRANSIT", estimatedDelivery: new Date(Date.now() + 6 * 86_400_000), shippedAt: now } });
  console.log("seeded", tag);
  // a product with one supplier and stated delivery days, kept apart so no other test changes what its page says
  const solo = await ingestProduct(atlas, item("Solo", { title: `${tag} Solo Thermal Kettle`, brand: "Kettlo", description: "<p>Stainless travel kettle</p>" }), new Date(), null);
  await importProduct(solo.supplierProductId!, { publish: true });
  const soloProduct = await prisma.product.findUniqueOrThrow({ where: { id: (await prisma.supplierProduct.findUniqueOrThrow({ where: { id: solo.supplierProductId! } })).productId! } });
  console.log(`live-slug ${soloProduct.slug}`);
}

// exit explicitly: the cache client would otherwise keep the process alive
(mode === "seed" ? seed() : clean()).then(async () => { await prisma.$disconnect(); process.exit(0); }).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
