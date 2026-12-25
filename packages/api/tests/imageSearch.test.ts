import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IMAGE_SEARCH_MAX_BYTES } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { NO_PHOTO_URL } from "../src/db/demoPhotos.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { indexPhotos, setPhotoNetForTests } from "../src/modules/imageSearch/photoIndex.js";
import { signUp } from "./signUp.js";

/**
 * Search by photo, with the real model and no network: the shop's photos are drawings served by a stand-in for the bucket.
 * What the model makes of real photographs is checked in the browser suite, against the demo photos.
 */
const app = createApp();
const stamp = Date.now();
const emails = ["admin", "a", "b"].map((n) => `img-${n}-${stamp}@lazaada.test`);
const HOST = `https://photos-${stamp}.example.com`;

const svg = (inside: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400"><rect width="400" height="400" fill="#f4f1ea"/>${inside}</svg>`);
const DRAWINGS: Record<string, Buffer> = {
  mug: svg(`<rect x="110" y="110" width="150" height="190" rx="16" fill="#c22"/><path d="M260 150h40a40 40 0 010 100h-40" fill="none" stroke="#c22" stroke-width="22"/><ellipse cx="185" cy="112" rx="75" ry="16" fill="#611"/>`),
  bike: svg(`<g fill="none" stroke="#123" stroke-width="10"><circle cx="110" cy="260" r="65"/><circle cx="290" cy="260" r="65"/><path d="M110 260l60-110h90l30 110M170 150l35 110h-95M205 260l55-110M150 140h40M255 150l-10-30h40"/></g>`),
  tree: svg(`<rect x="185" y="250" width="30" height="100" fill="#7a4a21"/><circle cx="200" cy="170" r="90" fill="#2c8a3c"/><circle cx="140" cy="210" r="55" fill="#37a24a"/><circle cx="260" cy="210" r="55" fill="#24742f"/>`),
};
let fetched: string[] = [];
const net = {
  resolve: async () => ["93.184.216.34"],
  fetchImpl: (async (input: URL) => {
    fetched.push(String(input));
    const drawing = DRAWINGS[/\/(\w+)-/.exec(input.pathname)?.[1] ?? ""];
    return drawing ? new Response(new Uint8Array(await sharp(drawing).jpeg().toBuffer())) : new Response("gone", { status: 404 });
  }) as unknown as typeof fetch,
};

type Verb = "get" | "post" | "patch";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
type Who = ReturnType<typeof as>;
let admin: Who;
const shops: string[] = [];
const p: Record<string, { id: string; slug: string; title: string }> = {};
const photo = (name: string) => `${HOST}/${name}-${stamp}.jpg`;

/** What a customer's phone would send: turned a little, darker, smaller and compressed again. */
const snapshot = (name: string) => sharp(DRAWINGS[name]!).rotate(8, { background: "#cfc8bb" }).modulate({ brightness: 0.85 }).resize(330).jpeg({ quality: 60 }).toBuffer();
const search = (body: Buffer, type = "application/octet-stream") => request(app).post("/api/v1/search/image").set("Content-Type", type).send(body);
const slugs = (body: { items: { slug: string }[] }) => body.items.map((i) => i.slug);

beforeAll(async () => {
  setPhotoNetForTests(net);
  const people = (await Promise.all(emails.map(signUp))).map(as) as [Who, Who, Who];
  admin = people[0];
  for (const who of people) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [i, who] of people.slice(1).entries()) {
    const made = await who("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name: `Photo shop ${i} ${stamp}`, city: "Austin, TX" }).expect(201);
    shops.push(made.body.shop.id as string);
    await admin("patch", `/admin/sellers/${shops[i]}`).send({ status: "APPROVED" }).expect(200);
  }
  // both shops sell the mug and use the very same picture: two listings, never one
  const listed: [string, number, string][] = [["mugA", 0, photo("mug")], ["mugB", 1, photo("mug")], ["bike", 0, photo("bike")], ["tree", 1, photo("tree")], ["broken", 0, photo("missing")], ["noPhoto", 0, NO_PHOTO_URL], ["paused", 0, photo("tree").replace("tree-", "tree-paused-")]];
  for (const [key, shop, url] of listed) {
    const made = await people[shop + 1]!("post", "/seller/products").send({ title: `Photo ${key} ${stamp}`, categoryId, price: "10.00", stock: 5 }).expect(201);
    p[key] = { id: made.body.id, slug: made.body.slug, title: `Photo ${key} ${stamp}` };
    await prisma.productImage.deleteMany({ where: { productId: made.body.id } });
    await prisma.productImage.create({ data: { productId: made.body.id, url, sort: 0 } });
  }
  await prisma.product.update({ where: { id: p["paused"]!.id }, data: { status: "ARCHIVED" } });
});

afterAll(async () => {
  setPhotoNetForTests({});
  // the stand-in has no other photos, so what it could not read for the seeded products is forgotten too
  await prisma.photoVector.deleteMany({ where: { OR: [{ url: { startsWith: HOST } }, { vector: null, indexedAt: { gte: new Date(stamp) } }] } });
  await prisma.product.deleteMany({ where: { sellerId: { in: shops } } });
  await prisma.seller.deleteMany({ where: { id: { in: shops } } });
  const users = (await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } })).map((u) => u.id);
  await prisma.adminAction.deleteMany({ where: { actorId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("the index of product photos", () => {
  it("reads each photo of a product on sale once, however many listings use it", async () => {
    fetched = [];
    await indexPhotos({ limit: 4, budgetMs: 20_000 });
    expect([...fetched].sort()).toEqual([photo("bike"), photo("missing"), photo("mug"), photo("tree")].sort());
    const rows = await prisma.photoVector.findMany({ where: { url: { startsWith: HOST } }, orderBy: { url: "asc" } });
    expect(rows.map((r) => [r.url, r.vector?.length ?? null, r.attempts])).toEqual([[photo("bike"), 384, 1], [photo("missing"), null, 1], [photo("mug"), 384, 1], [photo("tree"), 384, 1]]);
  });

  it("never reads the 'No photo yet' picture, which would match every blank image", async () => {
    expect(await prisma.photoVector.count({ where: { url: NO_PHOTO_URL } })).toBe(0);
  });

  it("tries a photo it could not read again only when asked to, and gives up after five times", async () => {
    const tries = async () => (await prisma.photoVector.findUniqueOrThrow({ where: { url: photo("missing") } })).attempts;
    await indexPhotos({ limit: 1, budgetMs: 5_000 });
    expect(await tries()).toBe(1);
    await prisma.photoVector.update({ where: { url: photo("missing") }, data: { attempts: 4 } });
    await indexPhotos({ limit: 1, budgetMs: 5_000, retry: true });
    expect(await tries()).toBe(5);
    await indexPhotos({ limit: 1, budgetMs: 5_000, retry: true });
    expect(await tries()).toBe(5);
  });

  it("is refreshed by a scheduled call that only the scheduler can make, which also forgets photos no product uses", async () => {
    await prisma.photoVector.create({ data: { url: `${HOST}/unused.jpg`, model: "old" } });
    const before = process.env["CRON_SECRET"];
    process.env["CRON_SECRET"] = "a-secret-for-this-test";
    try {
      await request(app).get("/api/v1/internal/image-index").expect(401);
      expect(await prisma.photoVector.count({ where: { url: `${HOST}/unused.jpg` } })).toBe(1);
      const done = await request(app).get("/api/v1/internal/image-index").set("Authorization", "Bearer a-secret-for-this-test").expect(200);
      expect(done.body).toMatchObject({ ok: true, forgotten: expect.any(Number) });
      expect(await prisma.photoVector.count({ where: { url: `${HOST}/unused.jpg` } })).toBe(0);
    } finally {
      if (before === undefined) delete process.env["CRON_SECRET"]; else process.env["CRON_SECRET"] = before;
    }
  });
});

describe("searching with a photo", () => {
  it("finds the product in a guest's own photo of it, first", async () => {
    for (const name of ["bike", "tree"]) {
      const res = await search(await snapshot(name)).expect(200);
      expect(slugs(res.body)[0]).toBe(p[name]!.slug);
      expect(res.body.items[0]).toMatchObject({ title: p[name]!.title, price: { formatted: "$10.00" }, seller: { name: expect.stringContaining("Photo shop") } });
      expect(res.body.compared).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps two shops' listings apart although they share one picture", async () => {
    const found = slugs((await search(await snapshot("mug")).expect(200)).body);
    expect(found.slice(0, 2).sort()).toEqual([p["mugA"]!.slug, p["mugB"]!.slug].sort());
    expect(new Set(found).size).toBe(found.length);
  });

  it("never offers what is not on sale", async () => {
    const tree = await snapshot("tree");
    expect(slugs((await search(tree)).body)).not.toContain(p["paused"]!.slug);
    await admin("patch", `/admin/sellers/${shops[1]}`).send({ status: "SUSPENDED" }).expect(200);
    try {
      expect(slugs((await search(tree)).body)).not.toContain(p["tree"]!.slug);
      expect(slugs((await search(await snapshot("mug"))).body)).not.toContain(p["mugB"]!.slug);
    } finally {
      await admin("patch", `/admin/sellers/${shops[1]}`).send({ status: "APPROVED" }).expect(200);
    }
  });

  it("answers with nothing when no product looks like the photo", async () => {
    const nothing = await sharp({ create: { width: 300, height: 300, channels: 3, background: "#777", noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png().toBuffer();
    const res = await search(nothing).expect(200);
    expect(slugs(res.body).filter((s) => Object.values(p).some((x) => x.slug === s))).toEqual([]);
  });

  it("finds a product added a moment ago, without waiting for the scheduled run", async () => {
    await prisma.product.update({ where: { id: p["paused"]!.id }, data: { status: "ACTIVE" } });
    try {
      expect(slugs((await search(await snapshot("tree")).expect(200)).body)).toContain(p["paused"]!.slug);
    } finally {
      await prisma.product.update({ where: { id: p["paused"]!.id }, data: { status: "ARCHIVED" } });
    }
  });

  it("keeps nothing of the photo that was sent", async () => {
    const mine = () => prisma.photoVector.findMany({ where: { url: { startsWith: HOST } }, orderBy: { url: "asc" } });
    const before = await mine();
    await search(await snapshot("mug")).expect(200);
    expect(await mine()).toEqual(before);
    const known = new Set((await prisma.productImage.findMany({ select: { url: true } })).map((i) => i.url));
    expect((await prisma.photoVector.findMany({ select: { url: true } })).filter((r) => !known.has(r.url))).toEqual([]);
  });

  it("takes JPEG, PNG and WebP by what the file is, not by what it is called", async () => {
    const drawing = sharp(DRAWINGS["bike"]!);
    for (const file of [await drawing.clone().jpeg().toBuffer(), await drawing.clone().png().toBuffer(), await drawing.clone().webp().toBuffer()]) {
      expect(slugs((await search(file).expect(200)).body)[0]).toBe(p["bike"]!.slug);
    }
    for (const file of [Buffer.from("<html><script>alert(1)</script></html>"), DRAWINGS["bike"]!, await drawing.clone().gif().toBuffer(), Buffer.from("MZ not a picture")]) {
      expect((await search(file).expect(415)).body.error.code).toBe("IMAGE_TYPE");
    }
    expect((await search(await drawing.clone().jpeg().toBuffer(), "image/jpeg").expect(415)).body.error.code).toBe("UPLOAD_CONTENT_TYPE");
    expect((await search(Buffer.alloc(0)).expect(415)).body.error.code).toBe("UPLOAD_CONTENT_TYPE");
  });

  it("refuses a file that is too large, broken, tiny, or a small file that unpacks into a huge picture", async () => {
    const jpeg = await sharp(DRAWINGS["mug"]!).jpeg().toBuffer();
    expect((await search(Buffer.concat([jpeg, Buffer.alloc(IMAGE_SEARCH_MAX_BYTES)])).expect(413)).body.error.code).toBe("IMAGE_TOO_LARGE");
    expect((await search(jpeg.subarray(0, Math.floor(jpeg.length / 3))).expect(422)).body.error.code).toBe("IMAGE_BROKEN");
    expect((await search(await sharp({ create: { width: 20, height: 20, channels: 3, background: "#f00" } }).png().toBuffer()).expect(422)).body.error.code).toBe("IMAGE_TOO_SMALL");
    const bomb = await sharp({ create: { width: 12_000, height: 12_000, channels: 3, background: "#000" } }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(IMAGE_SEARCH_MAX_BYTES);
    expect((await search(bomb).expect(422)).body.error.code).toBe("IMAGE_BROKEN");
  });

  it("limits how often one address may ask", async () => {
    process.env["RATE_LIMIT_IN_TEST"] = "1";
    try {
      const answers: number[] = [];
      for (let i = 0; i < 21; i += 1) answers.push((await search(Buffer.from("x"))).status);
      expect(answers.slice(0, 20).every((s) => s === 415)).toBe(true);
      expect(answers[20]).toBe(429);
    } finally {
      delete process.env["RATE_LIMIT_IN_TEST"];
    }
  });
});
