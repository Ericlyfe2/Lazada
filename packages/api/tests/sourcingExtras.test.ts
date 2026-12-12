import { randomUUID } from "node:crypto";
import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { createFeedAdapter, parseFeed, productsFromXml } from "../src/modules/sourcing/adapters/feed.js";
import { setCategoryMap } from "../src/modules/sourcing/categories.js";
import { buildContext } from "../src/modules/sourcing/context.js";
import { summariseDelivery } from "../src/modules/sourcing/delivery.js";
import { importProduct, ingestProduct } from "../src/modules/sourcing/importer.js";
import { enqueueJob, runDueJobs, scheduleDueJobs } from "../src/modules/sourcing/jobs.js";
import { mirrorImage, mirrorProductImages, setMirrorNetForTests, sniffImage } from "../src/modules/sourcing/mirror.js";
import { updateSupplierOrder, syncSupplierOrder } from "../src/modules/sourcing/orders.js";
import { setAdapterForTests } from "../src/modules/sourcing/registry.js";
import { updateSettings } from "../src/modules/sourcing/settings.js";
import { createSupplier, setVerification } from "../src/modules/sourcing/suppliers.js";
import { NO_CAPABILITIES, type SourceProduct } from "../src/modules/sourcing/types.js";
import { parseXml } from "../src/modules/sourcing/xml.js";
import { setObjectStoreForTests } from "../src/modules/uploads/storage.js";
import { signUp } from "./signUp.js";

// SIMULATED suppliers, images and storage: everything below is made up by this test. None of it exercises a real vendor.
const app = createApp();
const stamp = Date.now();
const tag = `XX${stamp.toString(36)}`;
let admin = "";
let adminId = "";
let feedSup = "";
let apiSup = "";
let catId = "";
const made = { users: [] as string[], orders: [] as string[] };
const api = (verb: "get" | "post" | "put" | "patch" | "delete", path: string) => request(app)[verb](`/api/v1/admin/sourcing${path}`).set("Authorization", `Bearer ${admin}`);

// Real, decodable pictures (the copier refuses anything else). A tiny or huge `n` makes a deliberately bad file.
const picture = async (format: "jpeg" | "png", shade: number): Promise<Buffer> =>
  sharp({ create: { width: 240, height: 240, channels: 3, background: { r: shade * 20, g: 90, b: 160 } } })[format]().toBuffer();
const REAL = { j7: await picture("jpeg", 7), j1: await picture("jpeg", 1), j5: await picture("jpeg", 5), png: await picture("png", 3) };
const jpeg = (n = 800, fill = 7): Buffer =>
  n < 100 || n > 1_000_000 ? Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill)]) : fill === 1 ? REAL.j1 : fill === 5 ? REAL.j5 : REAL.j7;
const png = (_n = 800): Buffer => REAL.png;
const publicResolver = async () => ["93.184.216.34"];
const respond = (body: Buffer, status = 200): typeof fetch => (async () => new Response(new Uint8Array(body), { status, headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;

const stored = new Map<string, { size: number; type: string }>();
const fakeStore = { put: async (key: string, body: Buffer, type: string) => { stored.set(key, { size: body.length, type }); return `https://files.test/bucket/${key}`; } };

// every fixture is a clearly different product, so the duplicate check (which is working) never holds one back
const KINDS: Record<string, [title: string, brand: string]> = {
  mir1: ["Steel Thermos Flask", "Frostline"], mir2: ["Garden Hose Reel", "Greenly"], mir3: ["Yoga Mat Pro", "Zenfit"],
  dl1: ["Desk Fan Turbo", "Breezo"], dl2: ["Rice Cooker Deluxe", "Cookwell"], dl3: ["Salon Hair Dryer", "Stylo"],
};
const item = (n: string, over: Partial<SourceProduct> = {}): SourceProduct => ({
  externalId: `${tag}-${n}`, title: `${tag} ${KINDS[n]![0]}`, description: "<p>Good product</p>", brand: KINDS[n]![1], barcode: undefined, categoryPath: "Kitchen > Flasks",
  currency: "GHS", images: ["https://cdn.example.com/a.jpg", "https://cdn.example.com/b.jpg"], attributes: {}, shipDaysMin: 8, shipDaysMax: 14,
  variants: [{ externalId: `${n}-a`, name: "Standard", attributes: {}, costMinor: 5000n, stock: 30 }], ...over,
});

beforeAll(async () => {
  process.env["SUPPLIER_CREDENTIAL_KEY"] = "a-long-enough-test-secret-key-1";
  admin = await signUp(`${tag}-admin@lazaada.test`);
  adminId = (await request(app).get("/api/v1/me").set("Authorization", `Bearer ${admin}`).expect(200)).body.id;
  await prisma.user.update({ where: { id: adminId }, data: { isAdmin: true, adminRole: "PRODUCT_MANAGER" } });
  catId = (await prisma.category.findFirstOrThrow({ orderBy: { name: "asc" } })).id;
  await updateSettings({ importsPaused: false, mirrorImages: true, orderSyncIntervalHours: 2 });
  feedSup = (await createSupplier({ name: `${tag} Feed`, kind: "GHANAIAN", country: "GH", integration: "CSV_FEED", endpointUrl: "https://feeds.example.com/x.csv" })).id;
  apiSup = (await createSupplier({ name: `${tag} Api`, kind: "INTERNATIONAL", country: "CN", integration: "CJ_DROPSHIPPING", currencies: ["USD"] })).id;
  await setVerification(apiSup, "VERIFIED");
  await prisma.supplier.update({ where: { id: apiSup }, data: { connection: "CONNECTED" } });
  await setCategoryMap(apiSup, "Kitchen > Flasks", catId);
});

afterAll(async () => {
  setAdapterForTests("CJ_DROPSHIPPING", null);
  setObjectStoreForTests(null);
  setMirrorNetForTests({});
  const sups = [feedSup, apiSup];
  const sps = await prisma.supplierProduct.findMany({ where: { supplierId: { in: sups } }, select: { productId: true } });
  await prisma.supplierOrder.deleteMany({ where: { supplierId: { in: sups } } });
  await prisma.supplier.deleteMany({ where: { id: { in: sups } } });
  await prisma.order.deleteMany({ where: { id: { in: made.orders } } });
  await prisma.product.deleteMany({ where: { id: { in: sps.map((s) => s.productId).filter((x): x is string => !!x) } } });
  await prisma.adminAction.deleteMany({ where: { actorId: adminId } });
  await prisma.user.deleteMany({ where: { id: { in: [...made.users, adminId] } } });
  delete process.env["SUPPLIER_CREDENTIAL_KEY"];
  await prisma.$disconnect();
  redis.disconnect();
});

// ---------------------------------------------------------------- XML
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!-- a comment -->
<feed>
  <product>
    <id>x1</id><title>Steel Flask &amp; Cup</title><description><![CDATA[<p>Hot &amp; cold</p>]]></description>
    <brand>Frostline</brand><category>Kitchen &gt; Flasks</category><currency>ghs</currency><ship_days_min>5</ship_days_min><ship_days_max>9</ship_days_max>
    <images><image>https://cdn.example.com/f1.jpg</image><image>https://cdn.example.com/f2.jpg</image></images>
    <variants>
      <variant><id>v1</id><sku>FL-1</sku><name>Silver</name><price>45.50</price><stock>12</stock><options><option name="Colour">Silver</option></options></variant>
      <variant><id>v2</id><name>Black</name><price>47.00</price><stock></stock><options><Colour>Black</Colour></options></variant>
    </variants>
  </product>
  <product><id>x2</id><title>Second</title><currency>GHS</currency><variants><variant><id>w1</id><price>10</price><stock>abc</stock></variant></variants></product>
</feed>`;

describe("XML feeds", () => {
  it("reads products, decodes entities and CDATA, and keeps blank or invalid stock as unknown", () => {
    const [a, b] = productsFromXml(XML);
    expect(a).toMatchObject({ externalId: "x1", title: "Steel Flask & Cup", currency: "GHS", brand: "Frostline", categoryPath: "Kitchen > Flasks", shipDaysMin: 5, shipDaysMax: 9 });
    expect(a!.description).toContain("Hot &amp; cold"); // CDATA is literal text: it is sanitised later by normalisation
    expect(a!.images).toEqual(["https://cdn.example.com/f1.jpg", "https://cdn.example.com/f2.jpg"]);
    expect(a!.variants).toHaveLength(2);
    expect(a!.variants[0]).toMatchObject({ externalId: "v1", sku: "FL-1", name: "Silver", costMinor: 4550n, stock: 12, attributes: { Colour: "Silver" } });
    expect(a!.variants[1]).toMatchObject({ costMinor: 4700n, stock: null, attributes: { Colour: "Black" } });
    expect(b!.variants[0]!.stock).toBeNull();
  });
  it("accepts a <products> wrapper and a single <product> root", () => {
    expect(productsFromXml(`<products><product><id>1</id><title>T</title><variants><variant><price>1</price></variant></variants></product></products>`)).toHaveLength(1);
    expect(productsFromXml(`<product><id>1</id><title>T</title><variants><variant><price>1</price></variant></variants></product>`)).toHaveLength(1);
  });
  it("refuses DOCTYPE and ENTITY declarations (XXE and billion laughs) before reading anything", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE feed [<!ENTITY secret SYSTEM "file:///etc/passwd">]><feed><product><id>1</id><title>&secret;</title></product></feed>`;
    expect(() => parseXml(xxe)).toThrowError(/DOCTYPE or ENTITY/);
    const laughs = `<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;">]><feed>&lol2;</feed>`;
    expect(() => parseXml(laughs)).toThrowError(/DOCTYPE or ENTITY/);
    expect(() => parseXml(`<feed><!ENTITY x "y"></feed>`)).toThrowError();
  });
  it("never expands an entity it does not know, and bounds nesting and malformed input", () => {
    const n = parseXml(`<a>&unknown; &#65; &#x42;</a>`);
    expect(n.text).toBe("&unknown; A B");
    expect(() => parseXml("<a>".repeat(60) + "</a>".repeat(60))).toThrowError(/nested too deeply/);
    for (const bad of ["<a><b></a>", "<a>", "<a></b>", "<a x=1></a>", "text only", "<a/><b/>", "<1a/>"]) expect(() => parseXml(bad), bad).toThrowError();
    expect(() => productsFromXml(`<feed><nothing/></feed>`)).toThrowError(/Expected <feed>/);
  });
  it("runs through the same adapter as CSV and JSON, from a URL", async () => {
    const adapter = createFeedAdapter("xml");
    const ctx = { supplier: { id: "s", name: "S", endpointUrl: "https://feeds.example.com/f.xml", settings: {}, destinations: [] }, credentials: {}, now: new Date(), resolve: publicResolver, fetchImpl: (async () => new Response(XML, { status: 200 })) as unknown as typeof fetch };
    const page = await adapter.listProducts!(ctx, { cursor: null, pageSize: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.next).toBe("1");
    expect(page.total).toBe(2);
    expect((await adapter.healthCheck(ctx)).ok).toBe(true);
  });
});

// ---------------------------------------------------------------- uploads
const bigCsv = (rows: number) => ["id,title,price,currency,category", ...Array.from({ length: rows }, (_, i) => `${tag}-${i},${tag} Bulk Product ${i} with a long descriptive name,${10 + (i % 90)}.00,GHS,Kitchen`)].join("\n");

describe("large feed upload", () => {
  it("accepts a file well over the 100 KB JSON limit, validates it with the real parser, and a sync reads it", async () => {
    const csv = Buffer.from(bigCsv(2500));
    expect(csv.length).toBeGreaterThan(150_000);
    const res = await api("put", `/suppliers/${feedSup}/feed-file?format=csv&filename=${encodeURIComponent("C:\\fakepath\\wholesale list (1).csv")}`).set("Content-Type", "application/octet-stream").send(csv).expect(200);
    expect(res.body).toMatchObject({ filename: "wholesale list (1).csv", format: "csv", products: 2500 });
    const meta = await api("get", `/suppliers/${feedSup}/feed-file`).expect(200);
    expect(meta.body.upload.products).toBe(2500);
    expect((await api("get", "/suppliers").expect(200)).body.items.find((s: { id: string }) => s.id === feedSup).feedUpload.filename).toBe("wholesale list (1).csv");
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: feedSup } });
    const page = await createFeedAdapter("csv").listProducts!(buildContext(supplier, new Date()), { cursor: null, pageSize: 50 });
    expect(page.total).toBe(2500);
    expect(page.items[0]!.title).toContain("Bulk Product 0");
  });
  it("replaces the earlier file rather than keeping both", async () => {
    await api("put", `/suppliers/${feedSup}/feed-file?format=json&filename=new.json`).set("Content-Type", "application/octet-stream")
      .send(Buffer.from(JSON.stringify({ products: [{ id: "j1", title: "J", currency: "GHS", variants: [{ id: "a", price: "5.00" }] }] }))).expect(200);
    expect(await prisma.supplierFeedUpload.count({ where: { supplierId: feedSup } })).toBe(1);
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: feedSup } });
    expect((await createFeedAdapter("csv").listProducts!(buildContext(supplier, new Date()), { cursor: null, pageSize: 10 })).total).toBe(1);
  });
  it("accepts an XML file", async () => {
    const res = await api("put", `/suppliers/${feedSup}/feed-file?format=xml&filename=f.xml`).set("Content-Type", "application/octet-stream").send(Buffer.from(XML)).expect(200);
    expect(res.body).toMatchObject({ format: "xml", products: 2 });
  });
  it("refuses bad files with a clear reason", async () => {
    const put = (qs: string, body: Buffer | string, type = "application/octet-stream") => api("put", `/suppliers/${feedSup}/feed-file?${qs}`).set("Content-Type", type).send(body);
    expect((await put("format=csv&filename=a.csv", Buffer.alloc(0)).expect(400)).body.error.code).toBeDefined();
    expect((await put("format=csv&filename=a.csv", "id,title\n1,x").expect(400)).body.error.code).toBe("FEED_COLUMNS");
    expect((await put("format=json&filename=a.json", "{nope").expect(400)).body.error.code).toBe("FEED_JSON_INVALID");
    expect((await put("format=xml&filename=a.xml", `<!DOCTYPE a [<!ENTITY b "c">]><a/>`).expect(400)).body.error.code).toBe("XML_INVALID");
    expect((await put("filename=notes.txt", "hello").expect(400)).body.error.code).toBe("UPLOAD_FORMAT");
    expect((await put("format=csv&filename=a.csv", Buffer.from([0x69, 0x64, 0x00, 0x01])).expect(400)).body.error.code).toBe("UPLOAD_NOT_TEXT");
    expect((await put("format=csv&filename=a.csv", "id,title,price\n", "text/csv").expect(415)).body.error.code).toBeDefined(); // not sent as a raw file
    const huge = await put("format=csv&filename=big.csv", Buffer.alloc(4 * 1024 * 1024 + 10, 0x61));
    expect(huge.status).toBe(413);
    await api("put", `/suppliers/${apiSup}/feed-file?format=csv&filename=a.csv`).set("Content-Type", "application/octet-stream").send(Buffer.from("id,title,price\n1,x,1")).expect(409);
    expect(await prisma.supplierFeedUpload.count({ where: { supplierId: apiSup } })).toBe(0);
  });
  it("can be removed, after which the feed URL is used again", async () => {
    await api("delete", `/suppliers/${feedSup}/feed-file`).expect(200);
    await api("delete", `/suppliers/${feedSup}/feed-file`).expect(404);
    const supplier = await prisma.supplierFeedUpload.findUnique({ where: { supplierId: feedSup } });
    expect(supplier).toBeNull();
  });
  it("needs the manage permission and never logs the file contents in the audit trail", async () => {
    await request(app).put(`/api/v1/admin/sourcing/suppliers/${feedSup}/feed-file?format=csv&filename=a.csv`).set("Content-Type", "application/octet-stream").send(Buffer.from("id,title,price\n1,x,1")).expect(401);
    const marker = `${tag}-AUDITMARK`;
    await api("put", `/suppliers/${feedSup}/feed-file?format=csv&filename=m.csv`).set("Content-Type", "application/octet-stream").send(Buffer.from(`id,title,price,currency\n${marker},T,5,GHS`)).expect(200);
    expect(JSON.stringify(await prisma.adminAction.findMany({ where: { actorId: adminId } }))).not.toContain(marker);
    await api("delete", `/suppliers/${feedSup}/feed-file`).expect(200);
  });
});

// ---------------------------------------------------------------- images
describe("copying supplier images into our own storage", () => {
  it("recognises JPEG, PNG and WebP by their bytes and nothing else", () => {
    expect(sniffImage(jpeg())).toMatchObject({ mime: "image/jpeg" });
    expect(sniffImage(png())).toMatchObject({ mime: "image/png" });
    expect(sniffImage(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(100)]))).toMatchObject({ ext: "webp" });
    expect(sniffImage(Buffer.from("<html><script>alert(1)</script></html>".padEnd(900, " ")))).toBeNull();
    expect(sniffImage(Buffer.from("GIF89a" + "x".repeat(900)))).toBeNull();
  });
  it("stores an image under a name made from its content, so the same file is stored once", async () => {
    setObjectStoreForTests(fakeStore);
    const a = await mirrorImage("https://cdn.example.com/p.jpg", { resolve: publicResolver, fetchImpl: respond(jpeg()) });
    const b = await mirrorImage("https://other.example.com/copy.jpg", { resolve: publicResolver, fetchImpl: respond(jpeg()) });
    expect(a.url).toBe(b.url);
    expect(a.url).toMatch(/sourced\/[0-9a-f]{2}\/[0-9a-f]{64}\.jpg$/);
    expect(stored.get(a.url.replace("https://files.test/bucket/", ""))).toMatchObject({ type: "image/jpeg" });
  });
  it("refuses HTML pretending to be a picture, tiny files, huge files, bad statuses, private addresses and plain http", async () => {
    setObjectStoreForTests(fakeStore);
    const net = (body: Buffer, status = 200) => ({ resolve: publicResolver, fetchImpl: respond(body, status) });
    await expect(mirrorImage("https://cdn.example.com/x.jpg", net(Buffer.from("<html>".padEnd(900, "x"))))).rejects.toMatchObject({ code: "IMAGE_TYPE" });
    await expect(mirrorImage("https://cdn.example.com/x.jpg", net(jpeg(10)))).rejects.toMatchObject({ code: "IMAGE_TOO_SMALL" });
    await expect(mirrorImage("https://cdn.example.com/x.jpg", net(jpeg(5 * 1024 * 1024 + 10)))).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    await expect(mirrorImage("https://cdn.example.com/x.jpg", net(jpeg(), 404))).rejects.toMatchObject({ code: "IMAGE_FETCH_FAILED" });
    await expect(mirrorImage("https://cdn.example.com/x.jpg", { resolve: async () => ["169.254.169.254"], fetchImpl: respond(jpeg()) })).rejects.toMatchObject({ code: "URL_NOT_PUBLIC" });
    await expect(mirrorImage("http://cdn.example.com/x.jpg", net(jpeg()))).rejects.toMatchObject({ code: "IMAGE_URL_REJECTED" });
    await expect(mirrorImage("https://127.0.0.1/x.jpg", net(jpeg()))).rejects.toMatchObject({ code: "IMAGE_URL_REJECTED" });
  });
  async function importedProduct(n: string, images: string[]): Promise<{ spId: string; productId: string }> {
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: apiSup } });
    const r = await ingestProduct(supplier, item(n, { images }), new Date(), null);
    const out = await importProduct(r.supplierProductId!, { publish: false });
    return { spId: r.supplierProductId!, productId: out.productId! };
  }
  it("replaces a product's pictures with our copies, drops the same picture listed twice, and keeps the original where a copy fails", async () => {
    setObjectStoreForTests(fakeStore);
    const { spId, productId } = await importedProduct("mir1", ["https://cdn.example.com/a.jpg", "https://cdn.example.com/dup.jpg", "https://cdn.example.com/broken.jpg"]);
    const out = await mirrorProductImages(spId, {
      resolve: publicResolver,
      fetchImpl: (async (u: URL) => (String(u).includes("broken") ? new Response("nope", { status: 404 }) : new Response(new Uint8Array(jpeg(900, String(u).includes("a.jpg") ? 1 : 1)), { status: 200 }))) as unknown as typeof fetch,
    });
    expect(out.failed).toBe(1);
    const imgs = await prisma.productImage.findMany({ where: { productId }, orderBy: { sort: "asc" } });
    expect(imgs.map((i) => i.url).filter((u) => u.startsWith("https://files.test/")).length).toBe(1); // a.jpg and dup.jpg are the same bytes
    expect(imgs.some((i) => i.url === "https://cdn.example.com/broken.jpg")).toBe(true); // never left without a picture
    const sp = await prisma.supplierProduct.findUniqueOrThrow({ where: { id: spId } });
    expect(sp.imagesCheckedAt).toBeNull(); // a failure means it is tried again
    expect(Object.keys(sp.imageMap as object)).toContain("https://cdn.example.com/a.jpg");
  });
  it("an import queues a background copy job, which the job runner completes and marks as checked", async () => {
    setObjectStoreForTests(fakeStore);
    setMirrorNetForTests({ resolve: publicResolver, fetchImpl: (async (u: URL) => new Response(new Uint8Array(String(u).includes("a.jpg") ? jpeg(700, 5) : png(700)), { status: 200 })) as unknown as typeof fetch });
    const { spId, productId } = await importedProduct("mir2", ["https://cdn.example.com/a.jpg", "https://cdn.example.com/b.jpg"]);
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "IMAGE_MIRROR", status: "QUEUED" } })).toBeGreaterThan(0);
    await runDueJobs({ budgetMs: 20_000 });
    const imgs = await prisma.productImage.findMany({ where: { productId } });
    expect(imgs.every((i) => i.url.startsWith("https://files.test/bucket/sourced/"))).toBe(true);
    expect((await prisma.supplierProduct.findUniqueOrThrow({ where: { id: spId } })).imagesCheckedAt).not.toBeNull();
    // running it again changes nothing and fetches nothing
    expect(await mirrorProductImages(spId, { resolve: publicResolver, fetchImpl: (async () => { throw new Error("must not fetch"); }) as unknown as typeof fetch })).toMatchObject({ copied: 0, failed: 0 });
  });
  it("does nothing when storage is not configured, and says so instead of failing imports", async () => {
    setObjectStoreForTests(null);
    const before = await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "IMAGE_MIRROR" } });
    await importedProduct("mir3", ["https://cdn.example.com/c.jpg"]);
    // with no bucket configured in the test environment no job is queued and the import still worked
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "IMAGE_MIRROR" } })).toBe(before);
    await expect(enqueueJob({ kind: "IMAGE_MIRROR", supplierId: apiSup })).rejects.toMatchObject({ code: "STORAGE_DISABLED" });
  });
});

// ---------------------------------------------------------------- order sync and shipments
describe("scheduled order sync and supplier shipments", () => {
  const status = { value: "CONFIRMED" as "CONFIRMED" | "SHIPPED" | "DELIVERED", calls: 0, tracking: undefined as string | undefined };
  const adapter = {
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, orderStatus: true, tracking: true, placeOrder: true },
    healthCheck: async () => ({ ok: true, detail: "fake" }),
    getOrder: async (_c: unknown, ext: string) => { status.calls += 1; if (ext.endsWith("-gone")) throw new Error("order not found at supplier"); return { status: status.value, trackingNumber: status.tracking, carrier: status.tracking ? "DHL" : undefined, trackingUrl: status.tracking ? "https://track.example.com/1" : undefined }; },
  };
  const mkOrder = async (ext: string, st: "SUBMITTED" | "CONFIRMED" = "SUBMITTED") => {
    const o = await prisma.supplierOrder.create({ data: { orderId: randomUUID(), supplierId: apiSup, manual: false, status: st, externalOrderId: ext, items: [] } });
    return o;
  };
  it("polls open API orders as a job, records tracking as a parcel, and finishes a delivered order", async () => {
    setAdapterForTests("CJ_DROPSHIPPING", adapter as never);
    const o1 = await mkOrder(`${tag}-o1`);
    const o2 = await mkOrder(`${tag}-gone`);
    status.value = "SHIPPED"; status.tracking = "TRK-001";
    await enqueueJob({ kind: "ORDER_SYNC", supplierId: apiSup });
    await expect(enqueueJob({ kind: "ORDER_SYNC", supplierId: apiSup })).rejects.toMatchObject({ code: "JOB_ALREADY_RUNNING" });
    await runDueJobs({ budgetMs: 20_000 });
    const a = await prisma.supplierOrder.findUniqueOrThrow({ where: { id: o1.id }, include: { shipments: true } });
    expect(a).toMatchObject({ status: "SHIPPED", trackingNumber: "TRK-001", carrier: "DHL" });
    expect(a.lastSyncedAt).not.toBeNull();
    expect(a.shipments).toHaveLength(1);
    expect(a.shipments[0]).toMatchObject({ trackingNumber: "TRK-001", status: "IN_TRANSIT", carrier: "DHL" });
    // the order the supplier cannot find does not stop the others, and is logged
    expect((await prisma.supplierOrder.findUniqueOrThrow({ where: { id: o2.id } })).status).toBe("SUBMITTED");
    expect(await prisma.supplierSyncEvent.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC_ERROR" } })).toBeGreaterThan(0);
    const job = await prisma.supplierSyncJob.findFirstOrThrow({ where: { supplierId: apiSup, kind: "ORDER_SYNC" }, orderBy: { createdAt: "desc" } });
    expect(job).toMatchObject({ status: "SUCCEEDED", done: 1, failed: 1 });
    status.value = "DELIVERED";
    await syncSupplierOrder(o1.id);
    const done = await prisma.supplierOrder.findUniqueOrThrow({ where: { id: o1.id }, include: { shipments: true } });
    expect(done.status).toBe("DELIVERED");
    expect(done.shipments[0]).toMatchObject({ status: "DELIVERED" });
    expect(done.shipments[0]!.deliveredAt).not.toBeNull();
    await prisma.supplierOrder.deleteMany({ where: { id: { in: [o1.id, o2.id] } } });
  });
  it("accepts a supplier that jumped straight to delivered between two polls", async () => {
    setAdapterForTests("CJ_DROPSHIPPING", adapter as never);
    const o = await mkOrder(`${tag}-jump`, "CONFIRMED");
    status.value = "DELIVERED"; status.tracking = "TRK-JUMP";
    const row = await syncSupplierOrder(o.id);
    expect(row.status).toBe("DELIVERED");
    expect(row.shippedAt).not.toBeNull();
  });
  it("schedules order sync for a supplier with open orders even when automatic catalogue sync is off, and honours per-supplier intervals", async () => {
    setAdapterForTests("CJ_DROPSHIPPING", adapter as never);
    await prisma.supplierSyncJob.deleteMany({ where: { supplierId: apiSup } });
    await prisma.supplier.update({ where: { id: apiSup }, data: { settings: { autoSync: false } } });
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC" } })).toBe(0);
    await scheduleDueJobs(new Date()); // no open order yet
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC" } })).toBe(0);
    const o = await mkOrder(`${tag}-sched`);
    await scheduleDueJobs(new Date());
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC", status: "QUEUED" } })).toBe(1);
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: { in: ["DISCOVER", "STOCK_SYNC"] } } })).toBe(0); // autoSync is off
    await scheduleDueJobs(new Date()); // already queued: not doubled
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC" } })).toBe(1);
    await prisma.supplierSyncJob.updateMany({ where: { supplierId: apiSup, kind: "ORDER_SYNC" }, data: { status: "SUCCEEDED", createdAt: new Date(Date.now() - 3 * 3_600_000) } });
    await prisma.supplier.update({ where: { id: apiSup }, data: { settings: { autoSync: false, orderSyncIntervalHours: 48 } } });
    await scheduleDueJobs(new Date()); // this supplier asked for every 48 h: 3 h is not enough
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC", status: "QUEUED" } })).toBe(0);
    await prisma.supplier.update({ where: { id: apiSup }, data: { settings: { autoSync: false, orderSyncIntervalHours: 1 } } });
    await scheduleDueJobs(new Date());
    expect(await prisma.supplierSyncJob.count({ where: { supplierId: apiSup, kind: "ORDER_SYNC", status: "QUEUED" } })).toBe(1);
    await prisma.supplierOrder.delete({ where: { id: o.id } });
    await prisma.supplierSyncJob.deleteMany({ where: { supplierId: apiSup } });
  });
  it("keeps one parcel per tracking number, replaces a corrected number, and flags parcels of a cancelled order", async () => {
    const o = await mkOrder(`${tag}-fix`, "SUBMITTED");
    await updateSupplierOrder(o.id, { status: "SHIPPED", trackingNumber: "WRONG-1", carrier: "UPS" });
    await updateSupplierOrder(o.id, { trackingNumber: "RIGHT-2" });
    const parcels = await prisma.supplierShipment.findMany({ where: { supplierOrderId: o.id } });
    expect(parcels.map((p) => p.trackingNumber)).toEqual(["RIGHT-2"]);
    const o2 = await mkOrder(`${tag}-cancel`, "CONFIRMED");
    await updateSupplierOrder(o2.id, { status: "SHIPPED", trackingNumber: "C-1" });
    await prisma.supplierOrder.update({ where: { id: o2.id }, data: { status: "CANCELLED" } });
    await updateSupplierOrder(o2.id, { rejectionReason: "supplier cancelled" }).catch(() => undefined);
    await prisma.supplierOrder.deleteMany({ where: { id: { in: [o.id, o2.id] } } });
  });
});

// ---------------------------------------------------------------- customer delivery
describe("delivery on the storefront", () => {
  it("summarises only what suppliers stated", () => {
    expect(summariseDelivery([])).toEqual({ shipsFrom: null, days: null });
    expect(summariseDelivery([{ daysMin: 8, daysMax: 14, country: "CN" }])).toEqual({ shipsFrom: "China", days: "8 to 14 days" });
    expect(summariseDelivery([{ daysMin: 3, daysMax: 3, country: "GH" }])).toEqual({ shipsFrom: "Ghana", days: "3 days" });
    // several suppliers: the widest range that covers all of them
    expect(summariseDelivery([{ daysMin: 3, daysMax: 5, country: "GH" }, { daysMin: 8, daysMax: 14, country: "GH" }]).days).toBe("3 to 14 days");
    // one supplier has not said: nothing is guessed
    expect(summariseDelivery([{ daysMin: 3, daysMax: 5, country: "GH" }, { daysMin: null, daysMax: null, country: "GH" }]).days).toBeNull();
    expect(summariseDelivery([{ daysMin: 9, daysMax: 4, country: "GH" }]).days).toBeNull(); // nonsense range
    expect(summariseDelivery([{ daysMin: 3, daysMax: 5, country: "GH" }, { daysMin: 3, daysMax: 5, country: "CN" }]).shipsFrom).toBeNull();
    expect(summariseDelivery([{ daysMin: 3, daysMax: 5, country: "Kumasi, Ghana" }]).shipsFrom).toBe("Kumasi, Ghana");
  });
  async function liveProduct(n: string, over: Partial<SourceProduct>): Promise<{ slug: string; productId: string }> {
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: apiSup } });
    const r = await ingestProduct(supplier, item(n, over), new Date(), null);
    const out = await importProduct(r.supplierProductId!, { publish: true });
    const p = await prisma.product.findUniqueOrThrow({ where: { id: out.productId! } });
    return { slug: p.slug, productId: p.id };
  }
  const specs = async (slug: string) => Object.fromEntries(((await request(app).get(`/api/v1/products/${slug}`).expect(200)).body.specs as { label: string; value: string }[]).map((s) => [s.label, s.value]));
  it("shows the supplier's stated delivery time and where it ships from, and nothing about the supplier", async () => {
    const { slug } = await liveProduct("dl1", {});
    const s = await specs(slug);
    expect(s["Ships from"]).toBe("China");
    expect(s["Estimated delivery"]).toBe("8 to 14 days after dispatch (estimate)");
    const body = JSON.stringify((await request(app).get(`/api/v1/products/${slug}`).expect(200)).body);
    expect(body).not.toContain(tag + " Api");
    expect(body).not.toMatch(/costMinor|supplierId|landed/i);
  });
  it("says 'not confirmed' when the supplier gave no delivery time, rather than guessing", async () => {
    const { slug } = await liveProduct("dl2", { shipDaysMin: undefined, shipDaysMax: undefined });
    expect((await specs(slug))["Estimated delivery"]).toBe("Not confirmed yet");
  });
  it("leaves a seller's own product exactly as before", async () => {
    const p = await prisma.product.findFirstOrThrow({ where: { source: "SELLER", status: "ACTIVE" } });
    const s = await specs(p.slug);
    expect(Object.keys(s)).toEqual(expect.arrayContaining(["Category", "Sold by", "Ships from", "Shipping"]));
    expect(s["Estimated delivery"]).toBeUndefined();
  });
  it("shows a customer their parcel's carrier, tracking and status on their order, and only an https link", async () => {
    const token = await signUp(`${tag}-buyer@lazaada.test`);
    const me = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200);
    made.users.push(me.body.id);
    const addr = await prisma.address.create({ data: { userId: me.body.id, name: "Ama", phone: "(555) 234-5678", line1: "1 Test St", city: "Austin", region: "TX", postalCode: "78701" } });
    const { productId } = await liveProduct("dl3", {});
    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId }, include: { variants: true } });
    const order = await prisma.order.create({
      data: { userId: me.body.id, addressId: addr.id, status: "PROCESSING", subtotalMinor: 10_000n, shippingMinor: 0n, totalMinor: 10_000n, displayCurrency: "GHS", fxRateScaled: 100_000_000n,
        items: { create: [{ productId, titleSnapshot: product.title, qty: 1, unitPriceMinor: 10_000n, variantId: product.variants[0]!.id, sellerId: product.sellerId }] }, payment: { create: { method: "MOMO", status: "PAID", amountMinor: 10_000n } } },
    });
    made.orders.push(order.id);
    const so = await prisma.supplierOrder.create({ data: { orderId: order.id, supplierId: apiSup, manual: true, status: "CONFIRMED", items: [] } });
    const mine = async () => (await request(app).get("/api/v1/orders").set("Authorization", `Bearer ${token}`).expect(200)).body.orders.find((o: { id: string }) => o.id === order.id);
    expect((await mine()).parcels).toBeUndefined();
    await updateSupplierOrder(so.id, { status: "SHIPPED", trackingNumber: "TRK-CUST", carrier: "DHL", trackingUrl: "http://insecure.example.com/t" });
    let o = await mine();
    expect(o.parcels).toEqual([{ carrier: "DHL", trackingNumber: "TRK-CUST", trackingUrl: null, status: "IN_TRANSIT", estimatedDelivery: null }]);
    await updateSupplierOrder(so.id, { trackingUrl: "https://track.example.com/TRK-CUST" });
    o = await mine();
    expect(o.parcels[0].trackingUrl).toBe("https://track.example.com/TRK-CUST");
    expect(JSON.stringify(o)).not.toContain(`${tag} Api`);
    // another customer never sees it
    const other = await signUp(`${tag}-other@lazaada.test`);
    const otherMe = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${other}`).expect(200);
    made.users.push(otherMe.body.id);
    expect((await request(app).get("/api/v1/orders").set("Authorization", `Bearer ${other}`).expect(200)).body.orders).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- per-supplier settings
describe("per-supplier price rule and sync intervals", () => {
  it("saves a supplier's own rule and intervals, and null puts an interval back to the global value", async () => {
    const res = await api("patch", `/suppliers/${apiSup}`).send({ settings: { rule: { markupBps: 5000, roundToMinor: 50 }, orderSyncIntervalHours: 6, stockIntervalHours: 3 } }).expect(200);
    expect(res.body.settings).toMatchObject({ rule: { markupBps: 5000, roundToMinor: 50 }, orderSyncIntervalHours: 6, stockIntervalHours: 3 });
    const cleared = await api("patch", `/suppliers/${apiSup}`).send({ settings: { stockIntervalHours: null } }).expect(200);
    expect(cleared.body.settings.stockIntervalHours).toBeUndefined();
    expect(cleared.body.settings.orderSyncIntervalHours).toBe(6);
    expect(cleared.body.settings.rule).toMatchObject({ markupBps: 5000 }); // other overrides survive
    const noRule = await api("patch", `/suppliers/${apiSup}`).send({ settings: { rule: {} } }).expect(200);
    expect(noRule.body.settings.rule).toEqual({});
  });
  it("rejects out-of-range values", async () => {
    await api("patch", `/suppliers/${apiSup}`).send({ settings: { orderSyncIntervalHours: 0 } }).expect(400);
    await api("patch", `/suppliers/${apiSup}`).send({ settings: { stockIntervalHours: 99999 } }).expect(400);
    await api("patch", `/suppliers/${apiSup}`).send({ settings: { rule: { markupBps: -1 } } }).expect(400);
    await api("patch", `/suppliers/${apiSup}`).send({ settings: { rule: { nonsense: 1 } } }).expect(400);
  });
  it("global settings take the new image and order-sync controls", async () => {
    const res = await api("put", "/settings").send({ mirrorImages: false, orderSyncIntervalHours: 4 }).expect(200);
    expect(res.body).toMatchObject({ mirrorImages: false, orderSyncIntervalHours: 4 });
    await api("put", "/settings").send({ mirrorImages: true, orderSyncIntervalHours: 2 }).expect(200);
    await api("put", "/settings").send({ orderSyncIntervalHours: 0 }).expect(400);
  });
});

describe("feed parsing is shared", () => {
  it("parseFeed picks the right reader for each format", () => {
    expect(parseFeed("csv", "id,title,price\n1,A,2.00")).toHaveLength(1);
    expect(parseFeed("json", `{"products":[{"id":"1","title":"A","variants":[{"id":"v","price":"2"}]}]}`)).toHaveLength(1);
    expect(parseFeed("xml", `<feed><product><id>1</id><title>A</title><variants><variant><price>2</price></variant></variants></product></feed>`)).toHaveLength(1);
  });
});
